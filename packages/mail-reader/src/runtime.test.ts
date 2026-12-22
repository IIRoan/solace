import { afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";

import { buildReaderFrameDocument } from "./frame-document";
import { connectMailReaderFrame, fitZoom, type MailReaderFrameCallbacks } from "./runtime";

type Box = { scrollWidth: number; clientWidth: number; height: number };

const observers: { callback: () => void; disconnected: boolean }[] = [];

class FakeResizeObserver {
  private readonly entry: { callback: () => void; disconnected: boolean };
  constructor(callback: () => void) {
    this.entry = { callback, disconnected: false };
    observers.push(this.entry);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {
    this.entry.disconnected = true;
  }
}

beforeAll(() => {
  Object.defineProperty(window, "ResizeObserver", { configurable: true, value: FakeResizeObserver });
});

afterEach(() => {
  observers.length = 0;
  document.body.replaceChildren();
});

function frameDocument(frame: HTMLIFrameElement): Document {
  const doc = frame.contentDocument;
  if (!doc) throw new Error("frame has no document");
  return doc;
}

/** jsdom has no layout, so the frame's root reports whatever box the test sets. */
function mount(html: string, box: Box = { scrollWidth: 400, clientWidth: 400, height: 120 }): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const doc = frameDocument(frame);
  doc.open();
  doc.write(
    buildReaderFrameDocument({ html, renderedDark: false, blockRemoteImages: true, quotesShown: false, style: { canvas: "#ffffff", padding: "0", fontSize: 16 } }),
  );
  doc.close();
  const root = doc.documentElement;
  Object.defineProperty(root, "scrollWidth", { configurable: true, get: () => box.scrollWidth });
  Object.defineProperty(root, "clientWidth", { configurable: true, get: () => box.clientWidth });
  root.getBoundingClientRect = () => ({ height: box.height }) as DOMRect;
  trackZoom(doc.body);
  return frame;
}

const zooms = new WeakMap<CSSStyleDeclaration, string>();

/** jsdom drops the zoom property, so the test records what the runtime sets. */
function trackZoom(body: HTMLElement): void {
  const { style } = body;
  const set = style.setProperty.bind(style);
  const remove = style.removeProperty.bind(style);
  style.setProperty = (property, value, priority) => {
    if (property === "zoom") zooms.set(style, value ?? "");
    set(property, value, priority);
  };
  style.removeProperty = (property) => {
    if (property === "zoom") zooms.set(style, "");
    return remove(property);
  };
}

const zoomOf = (doc: Document) => zooms.get(doc.body.style) ?? "";

function connect(frame: HTMLIFrameElement, callbacks: Partial<MailReaderFrameCallbacks> = {}) {
  const heights: number[] = [];
  const controls = connectMailReaderFrame(frame, { onHeight: (height) => heights.push(height), ...callbacks });
  if (!controls) throw new Error("not connected");
  return { controls, heights, doc: frameDocument(frame) };
}

function click(element: Element | null | undefined): MouseEvent {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  element?.dispatchEvent(event);
  return event;
}

describe("buildReaderFrameDocument", () => {
  const options = { html: "<p>Message</p>", renderedDark: false, blockRemoteImages: true, quotesShown: false };

  it("preserves native theme colors and asymmetric pixel padding", () => {
    const html = buildReaderFrameDocument({ ...options, style: { canvas: "#1a1a1a", padding: "0px 20px", fontSize: 14 } });
    expect(html).toContain("background:#1a1a1a;");
    expect(html).toContain("padding:0px 20px!important");
    expect(html).toContain("font-size:14px;");
  });

  it("uses safe defaults for malformed frame styles", () => {
    const style = { canvas: "#fff;display:none", padding: "20px</style>", fontSize: Number.NaN };
    const html = buildReaderFrameDocument({ ...options, style });
    expect(html).toContain("background:transparent;");
    expect(html).toContain("padding:0!important");
    expect(html).toContain("font-size:16px;");
    expect(html).not.toContain(style.canvas);
    expect(html).not.toContain(style.padding);
  });
});

describe("fitZoom", () => {
  it.each([
    [300, 400, 0.6, 1],
    [402, 400, 0.6, 1],
    [600, 400, 0, 0.666],
    [1000, 400, 0.6, 0.6],
    [1000, 400, 0, 0.4],
    [1000, 0, 0, 1],
  ])("fits %p into %p with a floor of %p as %p", (content, frame, minZoom, zoom) => {
    expect(fitZoom(content, frame, minZoom)).toBe(zoom);
  });
});

describe("connectMailReaderFrame", () => {
  it("returns null for a frame without a document", () => {
    expect(connectMailReaderFrame(document.createElement("iframe"), { onHeight: () => {} })).toBeNull();
  });

  it("reports the height at once and again only when it changes", () => {
    const box = { scrollWidth: 400, clientWidth: 400, height: 120 };
    const { heights } = connect(mount("<p>Hi</p>", box));
    expect(heights).toEqual([120]);
    observers[0]?.callback();
    box.height = 240.4;
    observers[0]?.callback();
    expect(heights).toEqual([120, 241]);
  });

  it("zooms a wide mail to fit, down to the floor, and back when the frame widens", () => {
    const box = { scrollWidth: 800, clientWidth: 400, height: 100 };
    const { doc } = connect(mount('<table width="800"><tr><td>Wide</td></tr></table>', box), { minZoom: 0 });
    expect(zoomOf(doc)).toBe("0.5");
    box.clientWidth = 900;
    doc.dispatchEvent(new Event("load"));
    expect(zoomOf(doc)).toBe("");

    box.clientWidth = 200;
    const web = connect(mount("<p>Wide</p>", box));
    expect(zoomOf(web.doc)).toBe("0.6");
  });

  it.each([
    ["a hidden wrapper", '<div id="target" style="display:none"><p>Only content</p></div>', "display"],
    ["an invisible wrapper", '<div id="target" style="visibility:hidden"><p>Only content</p></div>', "visibility"],
    ["a transparent wrapper", '<div id="target" style="opacity:0"><p>Only content</p></div>', "opacity"],
    ["a clipped wrapper", '<div id="target" style="max-height:0;overflow:hidden"><p>Only content</p></div>', "max-height"],
    ["a wrapper beside a tracking pixel", '<img src="data:," width="1" height="1"><div id="target" style="display:none">Only content</div>', "display"],
  ])("reveals %s when nothing else shows", (_label, html, property) => {
    const { doc } = connect(mount(html));
    expect(doc.getElementById("target")?.style.getPropertyPriority(property)).toBe("important");
  });

  it.each([
    ["a preheader beside visible content", '<div id="target" style="display:none">Preview text</div><p>Hello</p>'],
    ["a visible image after hidden text", '<div id="target" style="display:none">Preview</div><img src="data:," width="200" height="80">'],
    ["quoted history the reader hides", '<div id="target" data-solace-quote=""><p>On Mon, Robin wrote:</p></div>'],
  ])("leaves %s alone", (_label, html) => {
    const { doc } = connect(mount(html));
    expect(doc.getElementById("target")?.getAttribute("style") ?? "").not.toContain("important");
  });

  it("scrolls fragment links inside the frame and hands other links to onLink", () => {
    const onLink = jest.fn();
    const { doc } = connect(mount('<a href="#terms">Terms</a><a href="https://example.com/a"><span>  Read   more </span></a><h2 id="terms">Terms</h2>'), { onLink });
    const target = doc.getElementById("terms");
    const scrollIntoView = jest.fn();
    if (target) target.scrollIntoView = scrollIntoView;
    const [fragment, external] = Array.from(doc.querySelectorAll("a"));

    expect(click(fragment).defaultPrevented).toBe(true);
    expect(scrollIntoView).toHaveBeenCalled();
    expect(onLink).not.toHaveBeenCalled();
    expect(click(external?.querySelector("span")).defaultPrevented).toBe(true);
    expect(onLink).toHaveBeenCalledWith({ href: "https://example.com/a", text: "Read more" });
  });

  it("lets links open normally without onLink", () => {
    const { doc } = connect(mount('<a href="https://example.com/a">Site</a>'));
    expect(click(doc.querySelector("a")).defaultPrevented).toBe(false);
  });

  it("toggles quoted history on the frame's root", () => {
    const { controls, doc } = connect(mount("<p>Reply</p>"));
    controls.setQuotesShown(true);
    expect(doc.documentElement.getAttribute("data-solace-quotes")).toBe("shown");
    controls.setQuotesShown(false);
    expect(doc.documentElement.getAttribute("data-solace-quotes")).toBe("hidden");
  });

  it("stops listening and observing once disposed", () => {
    const onLink = jest.fn();
    const box = { scrollWidth: 400, clientWidth: 400, height: 100 };
    const { controls, heights, doc } = connect(mount('<a href="https://example.com/a">Site</a>', box), { onLink });
    controls.dispose();
    box.height = 300;
    doc.dispatchEvent(new Event("load"));
    observers[0]?.callback();
    expect(click(doc.querySelector("a")).defaultPrevented).toBe(false);
    expect(onLink).not.toHaveBeenCalled();
    expect(heights).toEqual([100]);
    expect(observers[0]?.disconnected).toBe(true);
  });
});
