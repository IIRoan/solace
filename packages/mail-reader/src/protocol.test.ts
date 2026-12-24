import { describe, expect, it } from "@jest/globals";

import { blockedImageSource, markBlockedImage, paintBlockedImages } from "./placeholders";
import { buildMailReaderShellDocument, mailReaderRenderScript, parseMailReaderMessage } from "./protocol";

describe("parseMailReaderMessage", () => {
  it("accepts each bridge message the reader script posts", () => {
    expect(parseMailReaderMessage('{"page":"r:1","type":"height","height":420}')).toEqual({ page: "r:1", type: "height", height: 420 });
    expect(parseMailReaderMessage('{"page":"r:1","type":"link","href":"https://example.com/","text":"Site"}')).toMatchObject({ type: "link" });
    expect(
      parseMailReaderMessage(
        JSON.stringify({
          page: "r:1",
          type: "analysis",
          analysis: { hasRemoteContent: true, trackers: { count: 1, hosts: ["t.example"] }, hasQuote: false, designed: true, renderedDark: false },
        }),
      ),
    ).toMatchObject({ type: "analysis" });
  });

  it.each([
    ["malformed JSON", "page:h:20"],
    ["an unknown type", '{"page":"r:1","type":"navigate","href":"https://example.com"}'],
    ["an extra key", '{"page":"r:1","type":"ready","run":"x"}'],
    ["an oversized link", JSON.stringify({ page: "r:1", type: "link", href: `https://example.com/${"a".repeat(20_000)}`, text: "" })],
    ["a negative height", '{"page":"r:1","type":"height","height":-5}'],
  ])("drops %s", (_label, data) => {
    expect(parseMailReaderMessage(data)).toBeNull();
  });
});

describe("native shell", () => {
  it("runs no page script and frames the mail without allow-scripts", () => {
    const shell = buildMailReaderShellDocument();
    expect(shell).toContain("script-src 'none'");
    expect(shell).toContain('<iframe sandbox="allow-same-origin"');
    expect(shell).not.toContain("allow-scripts");
    expect(shell).not.toContain("aria-hidden");
    expect(buildMailReaderShellDocument({ hiddenUntilLoaded: true })).toContain('<iframe aria-hidden="true"');
  });

  it("passes the mail to the reader as JSON, never as script text", () => {
    const script = mailReaderRenderScript({
      page: "r:1",
      input: { html: "</script><script>alert(1)</script>", appIsDark: false, emailAppearance: "auto", flipped: false, blockRemoteImages: true, blockTrackingPixels: true, darkCanvas: "#000" },
      frame: { canvas: "#fff", padding: "0", fontSize: 14 },
      quotesShown: false,
    });
    expect(script).toContain(JSON.stringify("</script><script>alert(1)</script>"));
  });
});

describe("blocked image placeholders", () => {
  it("keeps the sender's size and labels the image for screen readers", () => {
    const img = new DOMParser().parseFromString('<img src="https://cdn.example/a.png" width="300" height="80" alt="Logo">', "text/html").querySelector("img")!;
    markBlockedImage(img);
    expect(img.hasAttribute("src")).toBe(false);
    expect(img.getAttribute("aria-label")).toBe("Image blocked: Logo");
    paintBlockedImages(img.ownerDocument, false);
    expect(decodeURIComponent(img.getAttribute("src") ?? "")).toContain('width="300" height="80"');
  });

  it("falls back to a small chip and fits its label only where it has room", () => {
    expect(decodeURIComponent(blockedImageSource({ width: 120, height: 24 }, true))).toContain("Image blocked</text>");
    expect(decodeURIComponent(blockedImageSource({ width: 40, height: 40 }, true))).not.toContain("<text");
  });
});
