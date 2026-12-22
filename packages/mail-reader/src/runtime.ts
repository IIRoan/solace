import { QUOTES_ATTRIBUTE } from "./frame-document";

export type MailReaderFrameCallbacks = {
  onHeight: (height: number) => void;
  /** Takes over every link click; without it links follow their (already rewritten) href. */
  onLink?: (link: { href: string; text: string }) => void;
  /** Native fits the whole mail because the host scroll view owns zoom; web keeps text legible and scrolls sideways. */
  minZoom?: number;
};

export type MailReaderFrameControls = {
  setQuotesShown: (shown: boolean) => void;
  dispose: () => void;
};

/** Below this a 16px reader font drops under 10px, so web scrolls sideways instead. */
const DEFAULT_MIN_ZOOM = 0.6;
/** Rounding and borders often overflow by a pixel or two; that is not worth shrinking the mail. */
const FIT_SLACK = 2;
const REVEAL_SCAN_LIMIT = 5_000;
const LINK_TEXT_MAX_LENGTH = 512;
const SKIPPED = "[data-solace-quote], style, script, template, noscript, title";
const ZERO_LENGTH = /^0(?:\.0+)?(?:px)?$/;
const CLIPPED = /hidden|clip/;

/** The zoom that fits content into the frame, never below minZoom and never above 1. */
export function fitZoom(contentWidth: number, frameWidth: number, minZoom: number): number {
  if (frameWidth <= 0 || contentWidth <= frameWidth + FIT_SLACK) return 1;
  return Math.max(minZoom, Math.floor((frameWidth / contentWidth) * 1000) / 1000);
}

function hides(style: CSSStyleDeclaration): boolean {
  if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return true;
  if (Number.parseFloat(style.opacity) === 0) return true;
  if (!CLIPPED.test(`${style.overflow} ${style.overflowX} ${style.overflowY}`)) return false;
  return [style.height, style.maxHeight, style.width, style.maxWidth].some((value) => ZERO_LENGTH.test(value));
}

function unhide(element: Element, style: CSSStyleDeclaration): void {
  // Frame elements belong to another realm, so the cast stands in for an instanceof check that would always fail.
  const inline = (element as HTMLElement).style;
  element.removeAttribute("hidden");
  if (style.display === "none") inline.setProperty("display", "revert", "important");
  if (style.visibility !== "visible") inline.setProperty("visibility", "visible", "important");
  if (Number.parseFloat(style.opacity) === 0) inline.setProperty("opacity", "1", "important");
  if (CLIPPED.test(`${style.overflow} ${style.overflowX} ${style.overflowY}`)) {
    for (const [property, value] of [["height", "auto"], ["max-height", "none"], ["width", "auto"], ["max-width", "none"]] as const) {
      if (ZERO_LENGTH.test(style.getPropertyValue(property))) inline.setProperty(property, value, "important");
    }
  }
}

function isTinyImage(img: Element, style: CSSStyleDeclaration): boolean {
  return [img.getAttribute("width"), img.getAttribute("height"), style.width, style.height].some((value) => Number.parseFloat(value ?? "") <= 1);
}

/** Shows content the mail hid only when nothing else would be visible, so preheaders and hidden snippets stay hidden. */
function revealHiddenContent(doc: Document, view: Window): void {
  const { body } = doc;
  if (!body) return;
  const skip = (node: Node) => (node.nodeType === Node.ELEMENT_NODE && (node as Element).matches(SKIPPED) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, skip);
  const hidden = new Map<Node, boolean>([[body, hides(view.getComputedStyle(body))]]);
  const hiddenContent: Element[] = [];
  for (let node = walker.nextNode(), scanned = 0; node; node = walker.nextNode(), scanned += 1) {
    if (scanned >= REVEAL_SCAN_LIMIT) return;
    const parent = node.parentElement;
    const parentHidden = parent ? hidden.get(parent) === true : false;
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.nodeValue?.trim() || !parent) continue;
      if (!parentHidden) return;
      hiddenContent.push(parent);
      continue;
    }
    const element = node as Element;
    const style = view.getComputedStyle(element);
    const isHidden = parentHidden || hides(style);
    hidden.set(element, isHidden);
    if (element.localName !== "img" || isTinyImage(element, style)) continue;
    if (!isHidden) return;
    hiddenContent.push(element);
  }
  const visited = new Set<Element>();
  for (const start of hiddenContent) {
    for (let element: Element | null = start; element && !visited.has(element); element = element === body ? null : element.parentElement) {
      visited.add(element);
      const style = view.getComputedStyle(element);
      if (hides(style)) unhide(element, style);
    }
  }
}

function closestLink(target: EventTarget | null): Element | null {
  const node = target as Node | null;
  const element = node?.nodeType === Node.ELEMENT_NODE ? (node as Element) : (node?.parentElement ?? null);
  return element?.closest("a[href]") ?? null;
}

function decodeFragment(fragment: string): string {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

function absoluteHref(href: string, base: string): string {
  try {
    return new URL(href, base).href;
  } catch {
    return href;
  }
}

/** Wires a loaded reader frame from the host realm: reveal, fit, height, links and quotes; the frame itself runs no script. */
export function connectMailReaderFrame(frame: HTMLIFrameElement, callbacks: MailReaderFrameCallbacks): MailReaderFrameControls | null {
  const doc = frame.contentDocument;
  const view = frame.ownerDocument.defaultView;
  if (!doc || !view) return null;
  const root = doc.documentElement;
  const minZoom = callbacks.minZoom ?? DEFAULT_MIN_ZOOM;
  let lastHeight = -1;
  let disposed = false;

  const fit = () => {
    const style = doc.body?.style;
    if (!style) return;
    style.removeProperty("zoom");
    const zoom = fitZoom(root.scrollWidth, root.clientWidth, minZoom);
    if (zoom !== 1) style.setProperty("zoom", String(zoom));
  };

  const measure = () => {
    const scrollbar = root.scrollWidth > root.clientWidth ? Math.max(0, (doc.defaultView?.innerHeight ?? 0) - root.clientHeight) : 0;
    const height = Math.ceil(root.getBoundingClientRect().height + scrollbar);
    if (height === lastHeight) return;
    lastHeight = height;
    callbacks.onHeight(height);
  };

  const update = () => {
    if (disposed) return;
    fit();
    measure();
  };

  const onClick = (event: MouseEvent) => {
    const anchor = closestLink(event.target);
    const href = anchor?.getAttribute("href") ?? "";
    if (!anchor || !href) return;
    if (href.startsWith("#")) {
      event.preventDefault();
      const id = decodeFragment(href.slice(1));
      (doc.getElementById(id) ?? doc.getElementsByName(id)[0] ?? (id ? null : root))?.scrollIntoView();
      return;
    }
    if (!callbacks.onLink) return;
    event.preventDefault();
    const text = (anchor.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, LINK_TEXT_MAX_LENGTH);
    callbacks.onLink({ href: absoluteHref(href, doc.baseURI), text });
  };

  revealHiddenContent(doc, view);
  const observer = "ResizeObserver" in view ? new view.ResizeObserver(update) : null;
  observer?.observe(root);
  if (doc.body) observer?.observe(doc.body);
  doc.addEventListener("load", update, true);
  doc.addEventListener("click", onClick, true);
  doc.fonts?.ready.then(update).catch(() => undefined);
  update();

  return {
    setQuotesShown: (shown) => {
      root.setAttribute(QUOTES_ATTRIBUTE, shown ? "shown" : "hidden");
      update();
    },
    dispose: () => {
      disposed = true;
      observer?.disconnect();
      doc.removeEventListener("load", update, true);
      doc.removeEventListener("click", onClick, true);
    },
  };
}
