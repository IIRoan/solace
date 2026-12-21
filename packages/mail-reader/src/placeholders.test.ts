import { describe, expect, it } from "@jest/globals";

import { prepareMailReader } from "./prepare";
import { BLOCKED_ATTRIBUTE, blockedImageSource, markBlockedImage, paintBlockedImages } from "./placeholders";

function image(markup: string): HTMLImageElement {
  const img = new DOMParser().parseFromString(markup, "text/html").querySelector("img");
  if (!img) throw new Error("no image");
  return img;
}

function svg(size: { width: number; height: number }, dark = false): string {
  return decodeURIComponent(blockedImageSource(size, dark).replace(/^data:image\/svg\+xml,/, ""));
}

describe("markBlockedImage", () => {
  it.each([
    ['<img src="https://cdn.example/a.png" width="300" height="80">', "300x80"],
    ['<img src="https://cdn.example/a.png" style="width: 250px; height:60px">', "250x60"],
    ['<img src="https://cdn.example/a.png" width="100%" style="max-width:600px">', "120x24"],
    ['<img src="https://cdn.example/a.png" width="640">', "640x24"],
    ['<img src="https://cdn.example/a.png" width="0" height="99999">', "120x4096"],
  ])("records the size of %s", (markup, size) => {
    const img = image(markup);
    markBlockedImage(img);
    expect(img.hasAttribute("src")).toBe(false);
    expect(img.getAttribute(BLOCKED_ATTRIBUTE)).toBe(size);
  });

  it("labels an image without alt text", () => {
    const img = image('<img src="https://cdn.example/a.png" alt="  " title="Our logo">');
    markBlockedImage(img);
    expect(img.getAttribute("title")).toBe("Image blocked");
    expect(img.getAttribute("aria-label")).toBe("Image blocked");
  });
});

describe("paintBlockedImages", () => {
  it("paints only marked images and falls back on a damaged size", () => {
    const doc = new DOMParser().parseFromString(`<img src="cid:a@example.com"><img ${BLOCKED_ATTRIBUTE}="wide">`, "text/html");
    paintBlockedImages(doc, true);
    const [inline, marked] = Array.from(doc.querySelectorAll("img"));
    expect(inline?.getAttribute("src")).toBe("cid:a@example.com");
    expect(decodeURIComponent(marked?.getAttribute("src") ?? "")).toContain('width="120" height="24"');
  });
});

describe("blockedImageSource", () => {
  it("draws a rounded box with an icon and the label where it fits", () => {
    const large = svg({ width: 600, height: 200 });
    expect(large).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="600" height="200" viewBox="0 0 600 200">/);
    expect(large).toContain('rx="6"');
    expect(large).toContain("<path");
    expect(large).toContain("Image blocked</text>");
  });

  it("drops the label when narrow or short and the icon when tiny", () => {
    expect(svg({ width: 100, height: 200 })).not.toContain("<text");
    expect(svg({ width: 600, height: 16 })).not.toContain("<text");
    expect(svg({ width: 12, height: 12 })).not.toContain("<path");
    expect(svg({ width: 12, height: 12 })).toContain("<rect");
  });

  it("uses different colours in light and dark", () => {
    const size = { width: 300, height: 80 };
    expect(svg(size, false)).not.toBe(svg(size, true));
    expect(blockedImageSource(size, true)).not.toMatch(/[<>#"\s]/);
  });
});

describe("blocked images through prepareMailReader", () => {
  it("keeps the marker through the final sanitize so the placeholder is painted", () => {
    const { html } = prepareMailReader({
      html: '<img src="https://cdn.example/hero.png" width="320" height="90" alt="Hero">',
      appIsDark: true,
      emailAppearance: "auto",
      flipped: false,
      blockRemoteImages: true,
      blockTrackingPixels: true,
      darkCanvas: "#1a1a1a",
    });
    const img = new DOMParser().parseFromString(html, "text/html").querySelector("img");
    expect(img?.getAttribute(BLOCKED_ATTRIBUTE)).toBe("320x90");
    expect(img?.getAttribute("title")).toBe("Image blocked: Hero");
    expect(img?.getAttribute("src")).toBe(blockedImageSource({ width: 320, height: 90 }, true));
  });
});
