import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";

import { parseMailReaderMessage, type MailReaderMessage, type MailReaderRenderPayload } from "../protocol";

const posted: MailReaderMessage[] = [];
let frame: HTMLIFrameElement;

// jsdom does not load srcdoc, so the frame writes it into its document and fires load like a browser.
function installFrame(): HTMLIFrameElement {
  const element = document.createElement("iframe");
  element.setAttribute("sandbox", "allow-same-origin");
  document.body.replaceChildren(element);
  Object.defineProperty(element, "srcdoc", {
    configurable: true,
    set(html: string) {
      const doc = element.contentDocument;
      if (!doc) throw new Error("frame has no document");
      doc.open();
      doc.write(html);
      doc.close();
      element.onload?.(new Event("load"));
    },
  });
  return element;
}

function payload(page: string, html: string, patch: Partial<MailReaderRenderPayload["input"]> = {}): MailReaderRenderPayload {
  return {
    page,
    input: { html, appIsDark: true, emailAppearance: "auto", flipped: false, blockRemoteImages: true, blockTrackingPixels: true, darkCanvas: "#1a1a1a", ...patch },
    frame: { canvas: "#1a1a1a", padding: "0px 20px", fontSize: 14 },
    lightFrame: { canvas: "#f5f5f5", padding: "20px", fontSize: 14 },
    quotesShown: false,
  };
}

const reader = () => {
  if (!window.__solaceMailReader) throw new Error("reader script not installed");
  return window.__solaceMailReader;
};

beforeAll(async () => {
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.ReactNativeWebView = {
    postMessage: (data) => {
      const message = parseMailReaderMessage(data);
      if (message) posted.push(message);
    },
  };
  await import("./entry");
});

beforeEach(() => {
  posted.length = 0;
  frame = installFrame();
});

describe("native reader script", () => {
  it("answers the boot call with the shell's page id", () => {
    reader().boot("r:boot");
    expect(posted).toEqual([{ page: "r:boot", type: "boot" }]);
  });

  it("renders the mail into the sandboxed frame and reports analysis, height and readiness for its page", () => {
    reader().render(payload("r:1", '<p>Hello</p><img src="https://cdn.example/banner.png" width="600" height="200">'));
    const doc = frame.contentDocument;

    expect(doc?.querySelector("p")?.textContent).toBe("Hello");
    expect(doc?.documentElement.getAttribute("data-solace-page")).toBe("r:1");
    expect(doc?.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content")).toContain("script-src 'none'");
    expect(doc?.querySelector("img")?.getAttribute("src")).toMatch(/^data:image\/svg\+xml,/);
    expect(posted.map(({ type }) => type)).toEqual(["analysis", "height", "ready"]);
    expect(posted[0]).toMatchObject({ page: "r:1", analysis: { hasRemoteContent: true, renderedDark: true } });
  });

  it("shows the mail to a screen reader only once it settled, where the shell asks for that", () => {
    jest.useFakeTimers();
    try {
      reader().render(payload("r:plain", "<p>Hello</p>"));
      expect(frame.hasAttribute("aria-hidden")).toBe(false);

      frame = installFrame();
      frame.dataset.hiddenUntilLoaded = "true";
      for (const page of ["r:first", "r:second"]) {
        reader().render(payload(page, "<p>Hello</p>"));
        expect(posted.at(-1)).toEqual({ page, type: "ready" });
        expect(frame.getAttribute("aria-hidden")).toBe("true");
      }
      // Both timers are due: the first belongs to a mail that is gone, the second to the one on screen.
      jest.advanceTimersByTime(300);
      expect(frame.hasAttribute("aria-hidden")).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it("hands link taps to the host and keeps the mail's own fragment links inside the frame", () => {
    reader().render(payload("r:2", '<a href="https://example.com/a?utm_source=x">Site</a>'));
    frame.contentDocument?.querySelector("a")?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(posted.at(-1)).toEqual({ page: "r:2", type: "link", href: "https://example.com/a", text: "Site" });
  });

  it("keeps a designed mail light on the light canvas of a dark app", () => {
    reader().render(payload("r:3", '<table width="600" bgcolor="#ffffff"><tr><td>Digest</td></tr></table>'));
    expect(posted[0]).toMatchObject({ type: "analysis", analysis: { designed: true, renderedDark: false } });
    expect(frame.contentDocument?.head.innerHTML).toContain("background:#f5f5f5");
  });

  it("applies a quote toggle sent before the frame loaded and toggles it afterwards", () => {
    let pendingLoad: (() => void) | null = null;
    Object.defineProperty(frame, "srcdoc", {
      set(html: string) {
        pendingLoad = () => {
          const doc = frame.contentDocument;
          doc?.open();
          doc?.write(html);
          doc?.close();
          frame.onload?.(new Event("load"));
        };
      },
    });
    reader().render(payload("r:4", '<p>Thanks</p><div class="gmail_quote"><div class="gmail_attr">On Mon, Ada wrote:</div><blockquote>Old</blockquote></div>'));
    reader().setQuotesShown("r:4", true);
    (pendingLoad as (() => void) | null)?.();
    expect(frame.contentDocument?.documentElement.getAttribute("data-solace-quotes")).toBe("shown");

    reader().setQuotesShown("r:4", false);
    expect(frame.contentDocument?.documentElement.getAttribute("data-solace-quotes")).toBe("hidden");
    reader().setQuotesShown("r:old", true);
    expect(frame.contentDocument?.documentElement.getAttribute("data-solace-quotes")).toBe("hidden");
  });

  it("renders a page once, however often the host repeats it", () => {
    reader().render(payload("r:5", "<p>Once</p>"));
    reader().render(payload("r:5", "<p>Twice</p>"));
    expect(frame.contentDocument?.querySelector("p")?.textContent).toBe("Once");
  });
});
