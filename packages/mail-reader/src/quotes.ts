import { isBlank, isElement, isRealImage, isText, PHRASING_TAGS, readLines, type Line, type QuoteContainer } from "./quotes-lines";
import { isAttribution, isWrappedAttribution, QUOTED_LINE, RULE_LINE, startsQuotedMessage } from "./quotes-patterns";

export const QUOTE_ATTRIBUTE = "data-solace-quote";

const QUOTE_SELECTOR = `[${QUOTE_ATTRIBUTE}]`;
/** Apple Mail and Gmail leave a blank line or two between an attribution and its quote. */
const ATTRIBUTION_GAP = 2;

type Marks = { elements: Element[]; wrappers: Element[] };
type Mark = { line: number; apply: (marks: Marks) => void };
type ContainerQuote = { start: number; end: number; element: Element; attribution: Line | null };

function isMeaningful(node: Node): boolean {
  if (isElement(node)) return node.localName !== "br" && node.localName !== "wbr";
  return isText(node) && /\S/.test(node.data);
}

function hasMeaningfulBefore(node: Node): boolean {
  for (let sibling = node.previousSibling; sibling; sibling = sibling.previousSibling) if (isMeaningful(sibling)) return true;
  return false;
}

function hasMeaningfulAfter(node: Node): boolean {
  for (let sibling = node.nextSibling; sibling; sibling = sibling.nextSibling) if (isMeaningful(sibling)) return true;
  return false;
}

/** Outlook's reply rule, or Zoho's empty top-bordered div, drawn just above the quoted header. */
function isRule(node: Node): boolean {
  if (!isElement(node)) return false;
  if (node.localName === "hr") return true;
  const bordered = /border-top/i.test(node.getAttribute("style") ?? "") || node.classList.contains("zmail_extra_hr");
  return bordered && !/\S/.test(node.textContent ?? "") && !node.querySelector("img");
}

function withRulesAbove(node: Node): Node {
  let first = node;
  for (let sibling = first.previousSibling; sibling; sibling = sibling.previousSibling) {
    if (isRule(sibling)) first = sibling;
    else if (isMeaningful(sibling)) break;
  }
  return first;
}

function isMarked(node: Node): boolean {
  return (isElement(node) ? node : node.parentElement)?.closest(QUOTE_SELECTOR) != null;
}

/** Climbs to the outermost ancestor that begins where `node` does, unless `stop` says the parent holds too much. */
function liftStart(node: Node, root: Element, stop: (parent: Node) => boolean): Node {
  let current = node;
  for (let parent = current.parentNode; parent && parent !== root && !hasMeaningfulBefore(current) && !stop(parent); parent = current.parentNode) {
    current = parent;
  }
  return current;
}

function anchorOf(line: Line): Node {
  return line.offset > 0 && isText(line.node) ? line.node.splitText(line.offset) : line.node;
}

/** Marks `first` through `last` (or the parent's end); each inline run gets one span, blocks keep their place. */
function markRun(first: Node, last: Node | null, marks: Marks): void {
  const parent = first.parentNode;
  const document = first.ownerDocument;
  if (!parent || !document) return;
  let group: Node[] = [];
  const flush = () => {
    if (group.some((node) => isElement(node) || (isText(node) && /\S/.test(node.data)))) {
      const wrapper = document.createElement("span");
      wrapper.setAttribute(QUOTE_ATTRIBUTE, "");
      parent.insertBefore(wrapper, group[0] ?? null);
      for (const node of group) wrapper.appendChild(node);
      marks.wrappers.push(wrapper);
    }
    group = [];
  };
  for (let node: Node | null = first; node; ) {
    const next: Node | null = node === last ? null : node.nextSibling;
    if (isElement(node) && !PHRASING_TAGS.has(node.localName)) {
      flush();
      if (!node.hasAttribute(QUOTE_ATTRIBUTE)) {
        node.setAttribute(QUOTE_ATTRIBUTE, "");
        marks.elements.push(node);
      }
    } else {
      group.push(node);
    }
    node = next;
  }
  flush();
}

/** Marks `start` and everything after it up to the end of `stop`. */
function markToEnd(start: Node, stop: Node, root: Element, marks: Marks): void {
  const parent = start.parentNode;
  markRun(start, null, marks);
  for (let level = parent; level && level !== stop && level !== root; level = level.parentNode) {
    if (level.nextSibling) markRun(level.nextSibling, null, marks);
  }
}

function blockAncestor(node: Node, root: Element): Node {
  let current = node;
  while (current !== root && isElement(current) && PHRASING_TAGS.has(current.localName) && current.parentNode) current = current.parentNode;
  return current;
}

function markContainer(root: Element, quote: ContainerQuote, marks: Marks): void {
  if (isMarked(quote.element)) return;
  let end: Node = quote.element;
  while (end.parentNode && end.parentNode !== root && !hasMeaningfulBefore(end) && !hasMeaningfulAfter(end)) end = end.parentNode;
  let start: Node | null = quote.attribution ? anchorOf(quote.attribution) : null;
  while (start && start !== quote.element && start.contains(quote.element)) start = start.firstChild;
  const last = end;
  const first = start && start !== quote.element ? liftStart(start, root, (parent) => parent.contains(last)) : last;
  markRun(withRulesAbove(first.parentNode === last.parentNode ? first : last), last, marks);
}

function markQuotedMessage(root: Element, line: Line, marks: Marks): void {
  if (isMarked(line.node)) return;
  const start = withRulesAbove(liftStart(anchorOf(line), root, () => false));
  markToEnd(start, start.parentNode ? blockAncestor(start.parentNode, root) : root, root, marks);
}

function markQuotedLines(root: Element, line: Line, marks: Marks): void {
  if (isMarked(line.node)) return;
  markToEnd(liftStart(anchorOf(line), root, () => false), root, root, marks);
}

function hasVisibleLine(lines: Line[], from: number, to: number): boolean {
  for (let index = from; index < to; index++) if (!isBlank(lines[index] as Line)) return true;
  return false;
}

/** The first line of the attribution right above line `index`, or -1. */
function attributionAbove(lines: Line[], index: number, blocked: (index: number) => boolean): number {
  let line = index - 1;
  for (let gap = 0; line >= 0 && gap < ATTRIBUTION_GAP && !blocked(line) && isBlank(lines[line] as Line); gap++) line--;
  const candidate = lines[line];
  if (!candidate || blocked(line) || isBlank(candidate)) return -1;
  if (candidate.attribution) {
    while (line > 0 && !blocked(line - 1) && lines[line - 1]?.attribution) line--;
    return line;
  }
  if (isAttribution(candidate.text)) return line;
  const previous = lines[line - 1];
  return previous && !blocked(line - 1) && isWrappedAttribution(previous.text, candidate.text) ? line - 1 : -1;
}

/** Client quote containers and attributed blockquotes, unless they interleave with new text like an inline reply. */
function findContainerQuotes(lines: Line[], containers: QuoteContainer[]): ContainerQuote[] {
  const quotes: ContainerQuote[] = [];
  let floor = 0;
  for (const container of containers) {
    if (container.start < floor) continue;
    const attribution = attributionAbove(lines, container.start, (index) => index < floor);
    if (!container.marked && attribution < 0) continue;
    if (!hasVisibleLine(lines, container.start, container.end)) continue;
    const start = attribution < 0 ? container.start : attribution;
    quotes.push({ start, end: container.end, element: container.element, attribution: lines[attribution] ?? null });
    floor = container.end;
  }
  for (let index = 1; index < quotes.length; index++) {
    const previous = quotes[index - 1];
    const next = quotes[index];
    if (previous && next && hasVisibleLine(lines, previous.end, next.start)) return [];
  }
  return quotes;
}

/** The first line of a trailing run of `>` lines and its attribution, or -1; earlier `>` lines mean an inline reply. */
function findQuotedLines(lines: Line[], covered: Uint8Array, limit: number): number {
  let first = -1;
  let count = 0;
  let index = limit - 1;
  for (; index >= 0; index--) {
    const line = lines[index] as Line;
    if (covered[index] || isBlank(line)) continue;
    if (!QUOTED_LINE.test(line.text)) break;
    first = index;
    count++;
  }
  if (first < 0) return -1;
  for (let earlier = 0; earlier < index; earlier++) {
    if (!covered[earlier] && QUOTED_LINE.test(lines[earlier]?.text ?? "")) return -1;
  }
  const attribution = attributionAbove(lines, first, (line) => covered[line] === 1);
  if (attribution >= 0) return attribution;
  return count >= 2 ? first : -1;
}

function hasVisibleContent(root: Element): boolean {
  let node: Node | null = root.firstChild;
  while (node) {
    let descend = false;
    if (isText(node)) {
      if (/\S/.test(node.data)) return true;
    } else if (isElement(node) && !node.hasAttribute(QUOTE_ATTRIBUTE)) {
      if (node.localName === "img" && isRealImage(node)) return true;
      descend = node.localName !== "style";
    }
    if (descend && node.firstChild) {
      node = node.firstChild;
      continue;
    }
    let current: Node | null = node;
    while (current && current !== root && !current.nextSibling) current = current.parentNode;
    node = current && current !== root ? current.nextSibling : null;
  }
  return false;
}

function unmark(marks: Marks): void {
  for (const element of marks.elements) element.removeAttribute(QUOTE_ATTRIBUTE);
  for (const wrapper of marks.wrappers.reverse()) {
    while (wrapper.firstChild) wrapper.parentNode?.insertBefore(wrapper.firstChild, wrapper);
    wrapper.remove();
  }
}

/** Marks the quoted history of a reply or forward so the reader can hide it; returns whether anything was marked. */
export function markQuotedHistory(body: HTMLElement): boolean {
  const { lines, containers } = readLines(body);
  const covered = new Uint8Array(lines.length);
  const pending: Mark[] = [];

  for (const quote of findContainerQuotes(lines, containers)) {
    covered.fill(1, quote.start, quote.end);
    pending.push({ line: quote.start, apply: (marks) => markContainer(body, quote, marks) });
  }

  const text = (index: number) => (index < lines.length && !covered[index] ? lines[index]?.text || null : null);
  let separator = -1;
  for (let index = 0; index < lines.length && separator < 0; index++) if (startsQuotedMessage(text, index)) separator = index;
  if (separator >= 0) {
    let above = separator - 1;
    for (let gap = 0; above >= 0 && gap < ATTRIBUTION_GAP && !covered[above] && isBlank(lines[above] as Line); gap++) above--;
    const start = RULE_LINE.test(text(above) ?? "") ? above : separator;
    const line = lines[start] as Line;
    pending.push({ line: start, apply: (marks) => markQuotedMessage(body, line, marks) });
  }

  const quoted = findQuotedLines(lines, covered, separator < 0 ? lines.length : separator);
  const quotedLine = lines[quoted];
  if (quotedLine) pending.push({ line: quoted, apply: (marks) => markQuotedLines(body, quotedLine, marks) });

  // Later marks go first so splitting a text node never shifts an earlier line's offset.
  pending.sort((left, right) => right.line - left.line);
  const marks: Marks = { elements: [], wrappers: [] };
  for (const mark of pending) mark.apply(marks);
  if (!hasVisibleContent(body)) unmark(marks);
  return body.querySelector(QUOTE_SELECTOR) !== null;
}
