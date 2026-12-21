// Adapted from Aster Mail (github.com/Aster-Privacy/Aster-Mail), Copyright (c) 2026 Aster Communications Inc., AGPL-3.0-or-later; see packages/mail-reader/NOTICE.
export const QUOTE_ATTRIBUTE = "data-solace-quote";
export const QUOTE_SELECTOR = `[${QUOTE_ATTRIBUTE}]`;

/** Bounds every subtree scan so hostile markup cannot make one check walk the whole mail. */
export const MAX_SCAN = 2000;
const MAX_TEXT = 1000;

const NON_RENDERED_TAGS = new Set(["STYLE", "SCRIPT", "TEMPLATE", "NOSCRIPT", "TITLE", "HEAD"]);
const MEDIA_TAGS = new Set(["IMG", "VIDEO", "PICTURE"]);
const HIDDEN_STYLE = /display\s*:\s*none/i;
const VISIBLE_CHARACTER = /[^\s\u200b-\u200d\u2060\ufeff]/u;

export const INLINE_TAGS = new Set([
  "A", "ABBR", "B", "BDI", "BDO", "BIG", "CITE", "CODE", "DEL", "DFN", "EM", "FONT", "I", "IMG", "INS",
  "KBD", "LABEL", "MARK", "Q", "S", "SAMP", "SMALL", "SPAN", "STRIKE", "STRONG", "SUB", "SUP", "TIME",
  "TT", "U", "VAR", "WBR",
]);

const LINE_INLINE_TAGS = new Set(["A", "B", "I", "U", "EM", "STRONG", "FONT", "SMALL", "CODE", "SPAN"]);

export const LINE_BLOCK_TAGS = new Set([
  "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "BODY", "CENTER", "DD", "DETAILS", "DIV", "DL", "DT",
  "FIELDSET", "FIGURE", "FOOTER", "FORM", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HR", "LI",
  "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "SUMMARY", "TABLE", "TBODY", "TD", "TFOOT", "TH", "THEAD",
  "TR", "UL",
]);

export function isElement(node: Node, tag?: string): node is Element {
  return node.nodeType === Node.ELEMENT_NODE && (!tag || (node as Element).tagName === tag);
}

export function isText(node: Node): node is Text {
  return node.nodeType === Node.TEXT_NODE;
}

export function isMarked(node: Node): boolean {
  return isElement(node) && node.hasAttribute(QUOTE_ATTRIBUTE);
}

/** Elements whose contents never render: scripts, styles and inline-hidden boxes. */
export function isSkipped(node: Node): boolean {
  if (!isElement(node)) return false;
  if (NON_RENDERED_TAGS.has(node.tagName)) return true;
  return node.hasAttributes() && (node.hasAttribute("hidden") || HIDDEN_STYLE.test(node.getAttribute("style") ?? ""));
}

export function hasVisibleText(text: string): boolean {
  return VISIBLE_CHARACTER.test(text);
}

function isTiny(value: string | null): boolean {
  return value !== null && Number.parseFloat(value) <= 1;
}

/** Media a reader would see; one-pixel trackers are not. */
export function isMedia(node: Node): boolean {
  if (!isElement(node) || !MEDIA_TAGS.has(node.tagName)) return false;
  return !(node.tagName === "IMG" && (isTiny(node.getAttribute("width")) || isTiny(node.getAttribute("height"))));
}

export function following(node: Node, root: Node, descend: boolean): Node | null {
  if (descend && node.firstChild) return node.firstChild;
  for (let current: Node | null = node; current && current !== root; current = current.parentNode) {
    if (current.nextSibling) return current.nextSibling;
  }
  return null;
}

/** Yields `root` and its descendants in document order, leaving out subtrees `skip` rejects. */
export function* descendants(root: Node, skip: (node: Node) => boolean): Generator<Node> {
  let node: Node | null = root;
  while (node) {
    const skipped = skip(node);
    if (!skipped) yield node;
    node = following(node, root, !skipped);
  }
}

/** Whether a subtree holds visible text or media; a subtree too large to scan counts as content. */
export function hasContent(root: Node): boolean {
  let visits = 0;
  for (const node of descendants(root, isSkipped)) {
    if (++visits > MAX_SCAN) return true;
    if ((isText(node) && hasVisibleText(node.data)) || isMedia(node)) return true;
  }
  return false;
}

export function isBlank(node: Node): boolean {
  if (node.nodeType === Node.COMMENT_NODE) return true;
  if (isText(node)) return !hasVisibleText(node.data);
  if (!isElement(node)) return true;
  if (node.tagName === "BR") return true;
  if (node.tagName === "HR" || isMedia(node)) return false;
  return !hasContent(node);
}

export function collapseSpace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** The first characters of a subtree's text, uncollapsed. */
export function rawText(root: Node): string {
  let text = "";
  let visits = 0;
  for (const node of descendants(root, isSkipped)) {
    if (text.length >= MAX_TEXT || ++visits > MAX_SCAN) break;
    if (isText(node)) text += node.data.slice(0, MAX_TEXT - text.length);
    else if (isElement(node, "BR")) text += " ";
  }
  return text;
}

export function textOf(root: Node): string {
  return collapseSpace(rawText(root));
}

/** Resolves `own` on the nearest ancestor that defines it, memoizing every node passed on the way. */
export function nearest<T>(start: Node | null, root: Node, cache: Map<Node, T>, own: (el: Element) => T | undefined, fallback: T): T {
  const passed: Node[] = [];
  let result = fallback;
  for (let node = start; node && node !== root; node = node.parentNode) {
    const known = cache.get(node);
    if (known !== undefined) {
      result = known;
      break;
    }
    const value = isElement(node) ? own(node) : undefined;
    if (value !== undefined) {
      result = value;
      break;
    }
    passed.push(node);
  }
  for (const node of passed) cache.set(node, result);
  return result;
}

export function lineTop(node: Node): Node {
  let top = node;
  while (top.parentNode && isElement(top.parentNode) && LINE_INLINE_TAGS.has(top.parentNode.tagName) && !top.previousSibling) {
    top = top.parentNode;
  }
  return top;
}

export function lineTopEnd(node: Node): Node {
  let top = node;
  while (top.parentNode && isElement(top.parentNode) && LINE_INLINE_TAGS.has(top.parentNode.tagName) && !top.nextSibling) {
    top = top.parentNode;
  }
  return top;
}

export function siblingsFrom(node: Node | null): Node[] {
  const run: Node[] = [];
  for (let current = node; current; current = current.nextSibling) run.push(current);
  return run;
}

export function siblingsTo(node: Node | null): Node[] {
  const run: Node[] = [];
  for (let current = node; current; current = current.previousSibling) run.push(current);
  return run.reverse();
}

export function ancestorsOf(node: Node): Set<Node> {
  const ancestors = new Set<Node>();
  for (let current: Node | null = node; current; current = current.parentNode) ancestors.add(current);
  return ancestors;
}
