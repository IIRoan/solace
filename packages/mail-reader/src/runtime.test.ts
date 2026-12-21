// Adapted from Aster Mail (github.com/Aster-Privacy/Aster-Mail), Copyright (c) 2026 Aster Communications Inc., AGPL-3.0-or-later; see packages/mail-reader/NOTICE.
import { afterEach, describe, expect, it, jest } from "@jest/globals";

import { buildReaderContentSecurityPolicy, buildReaderFrameDocument } from "./frame-document";
import { connectMailReaderFrame, fitZoomFor, MIN_FIT_ZOOM, revealFullyHiddenContent } from "./runtime";

const frames: HTMLIFrameElement[] = [];

// jsdom has no ResizeObserver; the reader only needs one that can be observed and disconnected.
window.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

function frameWith(html: string, css = ""): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  frames.push(frame);
  const doc = frame.contentDocument;
  if (!doc) throw new Error("frame has no document");
  doc.head.innerHTML = `<style>${css}</style>`;
  doc.body.innerHTML = html;
  return frame;
}

function isShown(doc: Document, selector: string): boolean {
  for (let element = doc.querySelector<HTMLElement>(selector); element; element = element.parentElement) {
    const style = doc.defaultView?.getComputedStyle(element);
    if (style?.display === "none" || style?.visibility === "hidden") return false;
  }
  return true;
}

afterEach(() => {
  frames.splice(0).forEach((frame) => frame.remove());
});

describe("fitZoomFor", () => {
  it("leaves content that already fits at the reader's own zoom", () => {
    expect(fitZoomFor(600, 602)).toBe(1);
  });

  it("shrinks a wide newsletter to the available width", () => {
    expect(fitZoomFor(800, 400)).toBe(0.5);
  });

  it("never zooms past the reader's own preference", () => {
    expect(fitZoomFor(500, 450, 0.8)).toBe(0.8);
  });

  it("stops shrinking at the legibility floor unless the host fits everything", () => {
    expect(fitZoomFor(4000, 400)).toBe(MIN_FIT_ZOOM);
    expect(fitZoomFor(4000, 400, 1, 0)).toBe(0.1);
  });

  it("keeps the reader's zoom when nothing can be measured", () => {
    expect(fitZoomFor(0, 400)).toBe(1);
    expect(fitZoomFor(800, 0)).toBe(1);
  });
});

describe("revealFullyHiddenContent", () => {
  it("reveals content hidden by an inline style", () => {
    const doc = frameWith('<div id="w" style="display:none"><p>Hi there</p></div>').contentDocument!;
    expect(revealFullyHiddenContent(doc)).toBe(true);
    expect(isShown(doc, "#w")).toBe(true);
  });

  it("reveals content hidden by a style sheet rule", () => {
    const doc = frameWith('<div class="loading" id="w"><p>Hi there</p></div>', ".loading { visibility: hidden; }").contentDocument!;
    revealFullyHiddenContent(doc);
    expect(isShown(doc, "#w")).toBe(true);
  });

  it("reveals content with zero opacity or clipped to zero height", () => {
    const doc = frameWith('<div id="w" style="opacity:0"><div id="c" style="height:0;overflow:hidden">Hi there</div></div>').contentDocument!;
    revealFullyHiddenContent(doc);
    expect(doc.querySelector<HTMLElement>("#w")?.style.opacity).toBe("1");
    expect(doc.querySelector<HTMLElement>("#c")?.style.height).toBe("auto");
  });

  it("leaves a hidden preheader alone when other text or an image is visible", () => {
    const text = frameWith('<div id="pre" style="display:none">Preview text</div><p>Visible body</p>').contentDocument!;
    const image = frameWith('<div id="pre" style="display:none">Preview text</div><img src="data:," width="600" height="200">').contentDocument!;
    expect(revealFullyHiddenContent(text)).toBe(false);
    expect(revealFullyHiddenContent(image)).toBe(false);
    expect(isShown(text, "#pre")).toBe(false);
  });

  it("does not count a tracking pixel as visible content", () => {
    const doc = frameWith('<div id="w" style="display:none">Hi there</div><img src="data:," width="1" height="1">').contentDocument!;
    revealFullyHiddenContent(doc);
    expect(isShown(doc, "#w")).toBe(true);
  });

  it("leaves collapsed quoted history alone", () => {
    const doc = frameWith('<p>Reply</p><div data-solace-quote style="display:none">Older mail</div>').contentDocument!;
    expect(revealFullyHiddenContent(doc)).toBe(false);
  });

  it("reports nothing to reveal for an empty body", () => {
    expect(revealFullyHiddenContent(frameWith("").contentDocument!)).toBe(false);
  });
});

describe("buildReaderFrameDocument", () => {
  const document = (blockRemoteImages: boolean) =>
    buildReaderFrameDocument({
      html: "<p>Hello</p>",
      renderedDark: false,
      blockRemoteImages,
      quotesShown: false,
      style: { canvas: "transparent", padding: "20px", fontSize: 16 },
    });

  it.each([true, false])("always emits a script-free CSP before any style (blockRemoteImages=%s)", (blockRemoteImages) => {
    const doc = document(blockRemoteImages);
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(doc)?.[1] ?? "";
    for (const directive of ["default-src 'none'", "script-src 'none'", "style-src 'unsafe-inline'", "font-src data:", "form-action 'none'", "base-uri 'none'", "connect-src 'none'", "frame-src 'none'"]) {
      expect(csp).toContain(directive);
    }
    expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.indexOf("<style>"));
    expect(doc).toContain('<meta name="referrer" content="no-referrer">');
    expect(doc).toContain('data-solace-quotes="hidden"');
  });

  it("allows remote images only when the user opted in", () => {
    expect(buildReaderContentSecurityPolicy(false)).toContain("img-src data: blob:;");
    expect(buildReaderContentSecurityPolicy(false)).not.toContain("https:");
    expect(buildReaderContentSecurityPolicy(true)).toContain("img-src data: blob: https: http:;");
  });
});

describe("connectMailReaderFrame", () => {
  it("reports the height, hands links to the host and toggles quotes without a reload", () => {
    const frame = frameWith('<p>Reply <a href="https://example.com/a">link</a> <a href="#n">note</a></p><div data-solace-quote>Older</div><p id="n">Note</p>');
    const doc = frame.contentDocument!;
    doc.documentElement.setAttribute("data-solace-quotes", "hidden");
    const onHeight = jest.fn<(height: number) => void>();
    const onLink = jest.fn<(link: { href: string; text: string }) => void>();
    const controls = connectMailReaderFrame(frame, { onHeight, onLink });

    expect(onHeight).toHaveBeenCalled();
    const [link, note] = Array.from(doc.querySelectorAll("a"));
    link?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(onLink).toHaveBeenCalledWith({ href: "https://example.com/a", text: "link" });
    const fragment = new MouseEvent("click", { bubbles: true, cancelable: true });
    note?.dispatchEvent(fragment);
    expect(fragment.defaultPrevented).toBe(true);
    expect(onLink).toHaveBeenCalledTimes(1);

    controls?.setQuotesShown(true);
    expect(doc.documentElement.getAttribute("data-solace-quotes")).toBe("shown");
    controls?.dispose();
    link?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(onLink).toHaveBeenCalledTimes(1);
  });

  it("lets links follow their rewritten href when the host takes none", () => {
    const frame = frameWith('<a href="https://solace.test/mail/link#x.0">site</a>');
    connectMailReaderFrame(frame, { onHeight: () => undefined });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    frame.contentDocument?.querySelector("a")?.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
  });
});
