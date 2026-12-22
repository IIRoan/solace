/** Rendered lines are only read this far; attributions and headers are short. */
const MAX_LINE_LENGTH = 400;

export const PHRASING_TAGS = new Set([
  "a", "abbr", "b", "bdi", "bdo", "big", "br", "cite", "code", "del", "dfn", "em", "font", "i", "img", "ins", "kbd",
  "mark", "q", "rp", "rt", "ruby", "s", "samp", "small", "span", "strike", "strong", "sub", "sup", "time", "tt", "u", "wbr",
]);
const QUOTE_CLASSES = new Set(["protonmail_quote", "moz-forward-container", "tutanota_quote", "zmail_extra"]);
const ATTRIBUTION_CLASSES = new Set(["gmail_attr", "moz-cite-prefix", "gmail_quote_attribution"]);
const PRESERVED_WHITESPACE = /white-space\s*:\s*pre/i;

/** One rendered line; `node` (split at `offset` for preformatted text) is where it starts. */
export type Line = { text: string; node: Node; offset: number; image: boolean; attribution: boolean };

/** A blockquote or a client's quote wrapper, spanning lines [start, end). */
export type QuoteContainer = { element: Element; start: number; end: number; marked: boolean };

type Frame = { element: Element; block: boolean; container: QuoteContainer | null; attribution: boolean; pre: boolean };

export function isText(node: Node): node is Text {
  return node.nodeType === Node.TEXT_NODE;
}

export function isElement(node: Node): node is Element {
  return node.nodeType === Node.ELEMENT_NODE;
}

export function isBlank(line: Line): boolean {
  return !line.text && !line.image;
}

/** Tracking pixels and spacers are not content a reader would miss. */
export function isRealImage(img: Element): boolean {
  const width = Number.parseFloat(img.getAttribute("width") ?? "");
  const height = Number.parseFloat(img.getAttribute("height") ?? "");
  return !(width <= 2 || height <= 2);
}

function containerKind(element: Element): "marked" | "plain" | null {
  const tag = element.localName;
  for (const name of Array.from(element.classList)) {
    if (QUOTE_CLASSES.has(name) || name.endsWith("yahoo_quoted") || (name === "gmail_quote" && tag === "blockquote")) return "marked";
  }
  if (element.hasAttribute("data-quoted-html")) return "marked";
  if (tag !== "blockquote") return null;
  return element.getAttribute("type")?.toLowerCase() === "cite" ? "marked" : "plain";
}

function hasAttributionClass(element: Element): boolean {
  return Array.from(element.classList).some((name) => ATTRIBUTION_CLASSES.has(name));
}

/** Reads the body as the lines a reader sees, in one pass, and notes where quote containers start and end. */
export function readLines(root: Element): { lines: Line[]; containers: QuoteContainer[] } {
  const lines: Line[] = [];
  const containers: QuoteContainer[] = [];
  let text = "";
  let start: Node | null = null;
  let startOffset = 0;
  let image = false;
  let attribution = false;
  let attributionDepth = 0;
  let preDepth = 0;

  const begin = (node: Node, offset = 0) => {
    if (start) return;
    start = node;
    startOffset = offset;
  };
  const end = (force: boolean, fallback?: Node, fallbackOffset = 0) => {
    const trimmed = text.trim();
    const node = start ?? fallback;
    if ((trimmed || image || force) && node) {
      lines.push({ text: trimmed, node, offset: start ? startOffset : fallbackOffset, image, attribution });
      text = "";
      start = null;
      image = false;
      attribution = false;
    }
  };
  const append = (node: Text, raw: string, offset: number) => {
    if (text.length >= MAX_LINE_LENGTH) return;
    const piece = raw.slice(0, MAX_LINE_LENGTH).replace(/\s+/g, " ");
    if (!text && !piece.trim()) return;
    begin(node, offset);
    text += piece;
    if (attributionDepth) attribution = true;
  };
  const readText = (node: Text) => {
    const data = node.data;
    if (!preDepth) return append(node, data, 0);
    for (let from = 0; ; ) {
      const newline = data.indexOf("\n", from);
      append(node, data.slice(from, newline === -1 ? from + MAX_LINE_LENGTH : Math.min(newline, from + MAX_LINE_LENGTH)), from);
      if (newline === -1) return;
      end(true, node, from);
      from = newline + 1;
    }
  };
  const enter = (node: Node): Frame | null => {
    if (isText(node)) {
      readText(node);
      return null;
    }
    if (!isElement(node)) return null;
    const tag = node.localName;
    if (tag === "style") return null;
    if (tag === "br") {
      begin(node);
      end(true);
      return null;
    }
    if (tag === "img") {
      begin(node);
      if (isRealImage(node)) image = true;
      return null;
    }
    const kind = containerKind(node);
    const block = kind !== null || !PHRASING_TAGS.has(tag);
    if (block) {
      end(false);
      start = node;
      startOffset = 0;
    } else {
      begin(node);
    }
    const container = kind ? { element: node, start: lines.length, end: lines.length, marked: kind === "marked" } : null;
    if (container) containers.push(container);
    const frame = { element: node, block, container, attribution: hasAttributionClass(node), pre: tag === "pre" || PRESERVED_WHITESPACE.test(node.getAttribute("style") ?? "") };
    if (frame.attribution) attributionDepth++;
    if (frame.pre) preDepth++;
    return frame;
  };
  const leave = (frame: Frame) => {
    if (frame.block) end(false);
    if (start === frame.element && !text && !image) start = null;
    if (frame.container) frame.container.end = lines.length;
    if (frame.attribution) attributionDepth--;
    if (frame.pre) preDepth--;
  };

  const open: Frame[] = [];
  let node: Node | null = root.firstChild;
  while (node) {
    const frame = enter(node);
    if (frame && node.firstChild) {
      open.push(frame);
      node = node.firstChild;
      continue;
    }
    if (frame) leave(frame);
    let current: Node | null = node;
    while (current && !current.nextSibling) {
      current = current.parentNode;
      const parentFrame = current && current !== root ? open.pop() : undefined;
      if (!parentFrame) current = null;
      else leave(parentFrame);
    }
    node = current?.nextSibling ?? null;
  }
  end(false);
  return { lines, containers };
}
