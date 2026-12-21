// Adapted from Aster Mail (github.com/Aster-Privacy/Aster-Mail), Copyright (c) 2026 Aster Communications Inc., AGPL-3.0-or-later; see packages/mail-reader/NOTICE.

import { QUOTES_ATTRIBUTE } from "./frame-document";

export const FIT_SLACK_PX = 4;
export const MIN_FIT_ZOOM = 0.35;

const VISIBILITY_SCAN_LIMIT = 400;
const NON_RENDERED_TAGS = new Set(["STYLE", "SCRIPT", "TITLE", "TEMPLATE", "NOSCRIPT"]);
const RENDERABLE_MEDIA = "img, svg, video, canvas, picture, hr";
const FILLER_ONLY_TEXT = /^[\s\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u2060-\u2064\u3164\ufeff]*$/;
const LINK_TEXT_MAX_LENGTH = 512;

/** The zoom that fits `natural` into `available`, never above `baseZoom` nor below `minZoom`. */
export function fitZoomFor(natural: number, available: number, baseZoom = 1, minZoom = MIN_FIT_ZOOM): number {
  if (!(natural > 0) || !(available > 0)) return baseZoom;
  if (natural <= available + FIT_SLACK_PX) return baseZoom;
  return Math.round(Math.max(minZoom, Math.min(baseZoom, available / natural)) * 1000) / 1000;
}

function isZeroLength(value: string): boolean {
  return /^0(?:\.0+)?(?:px)?$/.test(value.trim());
}

function hidesSubtree(style: CSSStyleDeclaration): boolean {
  if (style.display === "none") return true;
  if (style.opacity !== "" && Number.parseFloat(style.opacity) === 0) return true;
  const clips = style.overflow !== "" && style.overflow !== "visible";
  return clips && (isZeroLength(style.maxHeight) || isZeroLength(style.height));
}

function isInvisible(style: CSSStyleDeclaration): boolean {
  return style.visibility === "hidden" || style.visibility === "collapse";
}

function hidingAncestors(node: Node, view: Window): HTMLElement[] {
  const hiding: HTMLElement[] = [];
  const isText = node.nodeType !== Node.ELEMENT_NODE;
  const nearest = isText ? node.parentElement : (node as HTMLElement);
  const nearestInvisible = Boolean(nearest) && isInvisible(view.getComputedStyle(nearest as Element));
  for (let element = nearest; element; element = element.parentElement) {
    const style = view.getComputedStyle(element);
    const shrinksText = isText && element === nearest && isZeroLength(style.fontSize);
    if (hidesSubtree(style) || shrinksText || (nearestInvisible && isInvisible(style))) hiding.push(element);
  }
  return hiding;
}

function isTrackingPixel(element: Element): boolean {
  return element.tagName === "IMG" && ["width", "height"].some((name) => ["0", "1"].includes((element.getAttribute(name) ?? "").trim()));
}

function forceVisible(element: HTMLElement, view: Window): void {
  const style = view.getComputedStyle(element);
  const set = (property: string, value: string) => element.style.setProperty(property, value, "important");
  if (style.display === "none") set("display", "revert");
  if (isInvisible(style)) set("visibility", "visible");
  if (style.opacity !== "" && Number.parseFloat(style.opacity) === 0) set("opacity", "1");
  if (isZeroLength(style.fontSize)) set("font-size", "14px");
  if (isZeroLength(style.maxHeight)) set("max-height", "none");
  if (isZeroLength(style.height)) set("height", "auto");
  if (isZeroLength(style.maxWidth)) set("max-width", "none");
  if (isZeroLength(style.width)) set("width", "auto");
  if (/px$/.test(style.lineHeight) && Number.parseFloat(style.lineHeight) < 2) set("line-height", "normal");
}

/** A mail whose every word is hidden (a broken template or a lone preheader) would read as empty, so it is shown instead. */
export function revealFullyHiddenContent(document: Document): boolean {
  const body = document.body;
  const view = document.defaultView;
  if (!body || !view) return false;
  const hiding = new Set<HTMLElement>();
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let scanned = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const parent = node.parentElement;
    if (!parent || NON_RENDERED_TAGS.has(parent.tagName) || parent.closest("[data-solace-quote]")) continue;
    if (FILLER_ONLY_TEXT.test(node.textContent ?? "")) continue;
    scanned += 1;
    if (scanned > VISIBILITY_SCAN_LIMIT) return false;
    const found = hidingAncestors(node, view);
    if (found.length === 0) return false;
    for (const element of found) hiding.add(element);
  }
  if (scanned === 0) return false;
  for (const element of body.querySelectorAll(RENDERABLE_MEDIA)) {
    if (!isTrackingPixel(element) && hidingAncestors(element, view).length === 0) return false;
  }
  for (const element of hiding) forceVisible(element, view);
  return true;
}

/** The frame's nodes belong to another realm, so `instanceof Element` would fail for them. */
function closestAnchor(target: EventTarget | null): Element | null {
  const node = target as Node | null;
  const element = node?.nodeType === Node.ELEMENT_NODE ? (node as Element) : (node?.parentElement ?? null);
  return element?.closest("a[href]") ?? null;
}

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

/** Wires a loaded reader frame from its host page: fit, reveal, height, links and the quote toggle. */
export function connectMailReaderFrame(frame: HTMLIFrameElement, callbacks: MailReaderFrameCallbacks): MailReaderFrameControls | null {
  const document = frame.contentDocument;
  const view = frame.contentWindow;
  const body = document?.body;
  const root = document?.documentElement;
  if (!document || !view || !body || !root) return null;
  const ResizeObserverClass = (frame.ownerDocument.defaultView ?? window).ResizeObserver;
  let active = true;
  let lastHeight = -1;
  let lastWidth = -1;

  const measure = () => {
    if (!active) return;
    const height = Math.ceil(Math.max(root.getBoundingClientRect().height, body.scrollHeight)) + Math.max(0, view.innerHeight - root.clientHeight);
    if (height !== lastHeight) {
      lastHeight = height;
      callbacks.onHeight(height);
    }
  };

  const fit = () => {
    if (!active) return;
    const available = frame.clientWidth;
    if (available <= 0) return;
    lastWidth = available;
    body.style.removeProperty("zoom");
    const natural = Math.max(body.scrollWidth, root.scrollWidth);
    const zoom = fitZoomFor(natural, available, 1, callbacks.minZoom);
    if (zoom !== 1) body.style.setProperty("zoom", String(zoom));
    measure();
  };

  const click = (event: MouseEvent) => {
    const anchor = closestAnchor(event.target);
    if (!anchor) return;
    const href = anchor.getAttribute("href") ?? "";
    if (href.startsWith("#")) {
      event.preventDefault();
      const id = href.slice(1);
      (document.getElementById(id) ?? document.getElementsByName(id)[0])?.scrollIntoView();
      return;
    }
    if (!callbacks.onLink) return;
    event.preventDefault();
    callbacks.onLink({
      href: (anchor as HTMLAnchorElement).href,
      text: (anchor.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, LINK_TEXT_MAX_LENGTH),
    });
  };

  const imageLoaded = () => fit();
  revealFullyHiddenContent(document);
  fit();
  measure();
  document.addEventListener("click", click, true);
  document.addEventListener("load", imageLoaded, true);
  const contentObserver = new ResizeObserverClass(measure);
  contentObserver.observe(root);
  const frameObserver = new ResizeObserverClass(() => {
    if (frame.clientWidth !== lastWidth) fit();
  });
  frameObserver.observe(frame);
  void document.fonts?.ready.then(fit, () => undefined);

  return {
    setQuotesShown(shown) {
      if (!active) return;
      root.setAttribute(QUOTES_ATTRIBUTE, shown ? "shown" : "hidden");
      fit();
    },
    dispose() {
      active = false;
      contentObserver.disconnect();
      frameObserver.disconnect();
      document.removeEventListener("click", click, true);
      document.removeEventListener("load", imageLoaded, true);
    },
  };
}
