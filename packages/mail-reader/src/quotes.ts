// Adapted from Aster Mail (github.com/Aster-Privacy/Aster-Mail), Copyright (c) 2026 Aster Communications Inc., AGPL-3.0-or-later; see packages/mail-reader/NOTICE.
import {
  ancestorsOf,
  collapseSpace,
  descendants,
  following,
  hasContent,
  hasVisibleText,
  INLINE_TAGS,
  isBlank,
  isElement,
  isMarked,
  isMedia,
  isSkipped,
  isText,
  lineTop,
  lineTopEnd,
  MAX_SCAN,
  nearest,
  QUOTE_ATTRIBUTE,
  QUOTE_SELECTOR,
  rawText,
  siblingsFrom,
  siblingsTo,
  textOf,
} from "./quotes-dom";
import { collectLines, findQuoteStart, findTrailingQuote, includeOriginalHeaderLine, resolveQuoteEnd } from "./quotes-lines";
import {
  introducesQuote,
  isAttributionText,
  isBoilerplateText,
  isOriginalHeader,
  isSeparatorText,
  startsQuoteHeader,
  startsWithFromHeader,
} from "./quotes-text";

/** Caps the readable-content checks, each of which may walk the whole mail. */
const MAX_ATTEMPTS = 64;
const SIBLING_SCAN = 50;
const PROTON_HEADER_SCAN = 200;
const MAX_BOILERPLATE_LENGTH = 400;

const SELF_QUOTE_SELECTOR = [
  ".protonmail_quote",
  ".gmail_quote:not(.gmail_quote_container)",
  "div.gmail_extra",
  "div.yahoo_quoted",
  "blockquote.iosymail",
  ".tutanota_quote",
  ".zmail_extra",
  ".skiff_quote",
  "blockquote[data-skiff-mail]",
  "div#mail-editor-reference-message-container",
  "div#isForwardContent",
  "blockquote#isReplyContent",
  "div#mailcontent",
  "div#origbody",
  "div#reply139content",
  "blockquote#oriMsgHtmlSeperator",
  'blockquote[type="cite" i]',
  '[name="quote"]',
  ".aster_quote",
  ".apple_content_edited",
  "[data-quoted-html]",
].join(",");
const SEPARATOR_SELECTOR = `hr#replySplit, hr#stopSpelling, #divRplyFwdMsg, [id='3D"divRplyFwdMsg"']`;
const REPLY_HEADER_SELECTOR = `#divRplyFwdMsg, [id='3D"divRplyFwdMsg"']`;
const ATTRIBUTION_SELECTOR = ".moz-cite-prefix, .gmail_attr, .aster_quote_attr";
const CELL_SELECTOR = "td, th";

const WORD_BORDERS = ["border-top:solid#e1e1e11", "border-top:solid#b5c4df1", "border-block-start:solid#e1e1e11", "border-block-start:solid#b5c4df1"];
const WORD_PADDINGS = ["padding:3", "padding-block:3"];
const WINDOWS_MAIL_AXES = [
  ["border-top-color:rgb(229,229,229)", "border-block-start-color:rgb(229,229,229)"],
  ["border-top-width:1px", "border-block-start-width:1px"],
  ["border-top-style:solid", "border-block-start-style:solid"],
];

type Context = { body: HTMLElement; doc: Document; lineEnds: Set<Node>; attempts: number; marked: boolean };
type PreviousLine = { start: Node; texts: string[]; rule: boolean; classed: boolean };

function isLineBreak(node: Node): boolean {
  return isElement(node) && (node.tagName === "BR" || !INLINE_TAGS.has(node.tagName));
}

function previousLine(ctx: Context, node: Node): PreviousLine | null {
  let previous = node.previousSibling;
  for (let budget = SIBLING_SCAN; previous && isBlank(previous); budget--) {
    if (budget === 0) return null;
    previous = previous.previousSibling;
  }
  if (!previous || isMarked(previous)) return null;
  if (isElement(previous) && isLineBreak(previous)) {
    const texts = collectLines(previous, ctx.lineEnds, MAX_SCAN).map((line) => line.text).filter(Boolean);
    return { start: previous, texts, rule: previous.tagName === "HR", classed: previous.matches(ATTRIBUTION_SELECTOR) };
  }
  const nodes: Node[] = [];
  for (let budget = SIBLING_SCAN; previous && budget > 0 && !isLineBreak(previous); budget--) {
    nodes.unshift(previous);
    previous = previous.previousSibling;
  }
  return { start: nodes[0], texts: [collapseSpace(nodes.map(rawText).join(""))], rule: false, classed: false };
}

function isAttributionLine(line: PreviousLine): boolean {
  return line.classed || (line.texts.length > 0 && line.texts.length <= 2 && introducesQuote(line.texts.join(" ")));
}

function isTailAttributed(line: PreviousLine): boolean {
  return line.texts.length > 1 && introducesQuote(line.texts[line.texts.length - 1]);
}

function isBoilerplateLine(line: PreviousLine): boolean {
  return line.rule || (line.texts.length === 1 && isBoilerplateText(line.texts[0]));
}

/** Where a quote element's run starts once its attribution, marker and rule above are taken in. */
function quoteStart(ctx: Context, quote: Element, needsAttribution: boolean): Node | null {
  let start: Node = quote;
  let attributed = !needsAttribution;
  for (let step = 0; step < 3; step++) {
    const line = previousLine(ctx, start);
    if (!line) break;
    if (step === 0 && isAttributionLine(line)) {
      attributed = true;
      start = line.start;
      continue;
    }
    if (step === 0 && isTailAttributed(line)) {
      attributed = true;
      break;
    }
    if (!isBoilerplateLine(line)) break;
    start = line.start;
  }
  return attributed ? start : null;
}

function isHistoryLine(nodes: Node[]): boolean {
  if (nodes.some((node) => isElement(node) && (node.tagName === "BLOCKQUOTE" || node.querySelector("blockquote") !== null))) return true;
  const text = collapseSpace(nodes.map(rawText).join(""));
  return text !== "" && (isOriginalHeader(text) || isAttributionText(text));
}

/** Proton writes the sender's signature inside its quote wrapper; the history starts at the header line. */
function protonHistoryStart(wrapper: Element): Node | null {
  let leading = false;
  let line: Node[] = [];
  let index = 0;
  for (const child of wrapper.childNodes) {
    if (++index > PROTON_HEADER_SCAN) return null;
    if (isElement(child, "BR")) {
      leading ||= line.some((node) => !isBlank(node));
      line = [];
      continue;
    }
    if (isLineBreak(child)) {
      if (isHistoryLine(line) || isHistoryLine([child])) return leading ? (line[0] ?? child) : null;
      leading ||= line.some((node) => !isBlank(node)) || !isBlank(child);
      line = [];
      continue;
    }
    line.push(child);
    if (isHistoryLine(line)) return leading ? line[0] : null;
  }
  return null;
}

function followingText(element: Element): string {
  let text = textOf(element);
  for (let next = element.nextSibling, budget = SIBLING_SCAN; !text && next && budget > 0; next = next.nextSibling, budget--) {
    text = textOf(next);
  }
  return text;
}

/** Outlook and Windows Mail open the quoted mail with a thin top border over a localized From header. */
function isOutlookSeparator(element: Element): boolean {
  if (element.tagName !== "DIV") return false;
  const style = (element.getAttribute("style") ?? "").toLowerCase().replace(/\s+/g, "");
  if (!style.includes("border-top") && !style.includes("border-block-start")) return false;
  const word = style.includes("border:none") && WORD_PADDINGS.some((p) => style.includes(p)) && WORD_BORDERS.some((p) => style.includes(p));
  const windowsMail = WINDOWS_MAIL_AXES.every((axis) => axis.some((p) => style.includes(p)));
  return (word || windowsMail) && startsWithFromHeader(followingText(element));
}

/** A separator alone in its wrapper stands for the wrapper, whose siblings hold the quoted mail. */
function walkUpIfFirstChild(ctx: Context, element: Element): Element {
  const parent = element.parentElement;
  return parent && parent !== ctx.body && parent.firstElementChild === element ? parent : element;
}

function introducesHeader(next: Element | null): boolean {
  return next !== null && (next.matches(REPLY_HEADER_SELECTOR) || startsQuoteHeader(textOf(next)));
}

function quoteRunAt(ctx: Context, element: Element): Node[] | null {
  if (!element.hasAttributes() && element.tagName !== "BLOCKQUOTE" && element.tagName !== "HR") return null;
  if (element.matches(SEPARATOR_SELECTOR)) {
    const line = previousLine(ctx, element);
    return siblingsFrom(line?.rule ? line.start : element);
  }
  if (element.tagName === "HR" && introducesHeader(element.nextElementSibling)) return siblingsFrom(element);
  if (isOutlookSeparator(element)) return siblingsFrom(walkUpIfFirstChild(ctx, element));
  if (element.tagName === "DIV" && element.matches(".protonmail_quote")) {
    const start = protonHistoryStart(element);
    if (start) return siblingsFrom(start);
  }
  const selfQuote = element.matches(SELF_QUOTE_SELECTOR);
  if (!selfQuote && element.tagName !== "BLOCKQUOTE") return null;
  const start = quoteStart(ctx, element, !selfQuote);
  if (!start) return null;
  const run: Node[] = [];
  for (let node: Node | null = start; node; node = node.nextSibling) {
    run.push(node);
    if (node === element) break;
  }
  return run;
}

function readableOutside(body: Element, excluded: Set<Node>): boolean {
  for (const node of descendants(body, (n) => excluded.has(n) || isMarked(n) || isSkipped(n))) {
    if (isMedia(node)) return true;
    if (!isText(node) || !hasVisibleText(node.data)) continue;
    if (node.data.length > MAX_BOILERPLATE_LENGTH || !isBoilerplateText(node.data.trim())) return true;
  }
  return false;
}

function markRun(doc: Document, run: Node[]): Element | null {
  const [first] = run;
  if (!first) return null;
  for (const node of run) {
    if (!isElement(node)) continue;
    node.removeAttribute(QUOTE_ATTRIBUTE);
    for (const inner of node.querySelectorAll(QUOTE_SELECTOR)) inner.removeAttribute(QUOTE_ATTRIBUTE);
  }
  if (run.length === 1 && isElement(first)) {
    first.setAttribute(QUOTE_ATTRIBUTE, "");
    return first;
  }
  const wrapper = doc.createElement("div");
  wrapper.setAttribute(QUOTE_ATTRIBUTE, "");
  first.parentNode?.insertBefore(wrapper, first);
  for (const node of run) wrapper.append(node);
  return wrapper;
}

/** Marks the runs unless that would leave nothing readable outside the quotes. */
function attempt(ctx: Context, runs: Node[][]): Element | null {
  const kept = runs.filter((run) => run.some((node) => isElement(node) || !isBlank(node)));
  if (kept.length === 0 || ctx.attempts-- <= 0) return null;
  const nodes = kept.flat();
  if (!nodes.some(hasContent) || !readableOutside(ctx.body, new Set(nodes))) return null;
  ctx.marked = true;
  let last: Element | null = null;
  for (const run of kept) last = markRun(ctx.doc, run) ?? last;
  return last;
}

function markElementQuotes(ctx: Context): void {
  let node = following(ctx.body, ctx.body, true);
  while (node) {
    const skipped = isSkipped(node);
    const run = isElement(node) && !skipped ? quoteRunAt(ctx, node) : null;
    const marked = run ? attempt(ctx, [run]) : null;
    node = following(marked ?? node, ctx.body, !marked && !skipped);
  }
}

function runsToEnd(start: Node, scope: Node): Node[][] {
  const runs = [siblingsFrom(start)];
  for (let node = start; node.parentNode && node.parentNode !== scope; ) {
    node = node.parentNode;
    runs.push(siblingsFrom(node.nextSibling));
  }
  return runs;
}

/** The sibling runs covering `start` through `end` without splitting any element. */
function boundedRuns(start: Node, end: Node): Node[][] {
  const endAncestors = ancestorsOf(end);
  if (endAncestors.has(start)) return [[start]];
  if (ancestorsOf(start).has(end)) return runsToEnd(start, end);
  const runs: Node[][] = [];
  let left = start;
  while (left.parentNode && !endAncestors.has(left.parentNode)) {
    runs.push(left === start ? siblingsFrom(left) : siblingsFrom(left.nextSibling));
    left = left.parentNode;
  }
  let right = end;
  while (right.parentNode && right.parentNode !== left.parentNode) {
    runs.push(right === end ? siblingsTo(right) : siblingsTo(right.previousSibling));
    right = right.parentNode;
  }
  const middle: Node[] = [];
  for (let node = left === start ? left : left.nextSibling; node && (node !== right || right === end); node = node.nextSibling) {
    middle.push(node);
    if (node === right) break;
  }
  runs.push(middle);
  return runs;
}

function isSeparatorNode(node: Node): boolean {
  return isElement(node) && (node.tagName === "HR" || isSeparatorText(textOf(node)));
}

function previousMeaningful(node: Node): Node | null {
  let previous = node.previousSibling;
  for (let budget = SIBLING_SCAN; previous && budget > 0 && isBlank(previous) && !isSeparatorNode(previous); budget--) {
    previous = previous.previousSibling;
  }
  return previous;
}

function isCell(node: Node): boolean {
  return isElement(node) && node.matches(CELL_SELECTOR);
}

/** Climbs from a quote's first line to the outermost box it opens, taking a separator rule above along. */
function quoteStartNode(body: Element, first: Node, end: Node | null): Node {
  const stop = end ? ancestorsOf(end) : null;
  let node = lineTop(first);
  while (node.parentNode && node.parentNode !== body && !isCell(node.parentNode) && !stop?.has(node.parentNode) && !previousMeaningful(node)) {
    node = node.parentNode;
  }
  const previous = previousMeaningful(node);
  return previous && isSeparatorNode(previous) ? previous : node;
}

function markLineQuote(ctx: Context): void {
  const lines = collectLines(ctx.body, ctx.lineEnds);
  const found = findQuoteStart(lines) ?? findTrailingQuote(lines);
  if (!found) return;
  const end = resolveQuoteEnd(lines, found.bodyFrom);
  if (!end) return;
  const endNode = end.toEnd ? null : lineTopEnd(lines[end.end].last);
  const start = quoteStartNode(ctx.body, lines[includeOriginalHeaderLine(lines, found.start)].first, endNode);
  const cell = (isElement(start) ? start : start.parentElement)?.closest(CELL_SELECTOR);
  const scope = cell && ctx.body.contains(cell) ? cell : ctx.body;
  if (endNode && !scope.contains(endNode)) return;
  attempt(ctx, endNode ? boundedRuns(start, endNode) : runsToEnd(start, scope));
}

function preservesNewlines(element: Element): boolean | undefined {
  if (element.tagName === "PRE") return true;
  const match = /white-space\s*:\s*([a-z-]+)/i.exec(element.getAttribute("style") ?? "");
  return match ? /^(?:pre|break-spaces)/i.test(match[1]) : undefined;
}

/** Gives every preformatted line its own text node so a quote can start mid-block; undone when nothing is marked. */
function splitPreformattedLines(ctx: Context): () => void {
  const cache = new Map<Node, boolean>();
  const targets: Text[] = [];
  for (const node of descendants(ctx.body, isSkipped)) {
    if (isText(node) && node.data.includes("\n") && nearest(node.parentNode, ctx.body, cache, preservesNewlines, false)) targets.push(node);
  }
  const splits = targets.map((target) => {
    const original = target.data;
    const parts = original.split(/(?<=\n)/);
    const added = parts.slice(1).map((part) => ctx.doc.createTextNode(part));
    target.data = parts[0];
    const fragment = ctx.doc.createDocumentFragment();
    for (const node of added) fragment.append(node);
    target.after(fragment);
    for (const node of [target, ...added]) if (node.data.endsWith("\n")) ctx.lineEnds.add(node);
    return { target, original, added };
  });
  return () => {
    for (const { target, original, added } of splits) {
      target.data = original;
      for (const node of added) node.remove();
    }
  };
}

/** Marks the outermost quoted history under `body` with `data-solace-quote`; true when anything was marked. */
export function markQuotedHistory(body: HTMLElement): boolean {
  for (const foreign of body.querySelectorAll(QUOTE_SELECTOR)) foreign.removeAttribute(QUOTE_ATTRIBUTE);
  const ctx: Context = { body, doc: body.ownerDocument, lineEnds: new Set(), attempts: MAX_ATTEMPTS, marked: false };
  const restore = splitPreformattedLines(ctx);
  markElementQuotes(ctx);
  markLineQuote(ctx);
  if (!ctx.marked) restore();
  return ctx.marked;
}
