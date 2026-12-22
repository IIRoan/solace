import { describe, expect, it } from "@jest/globals";
import { extractComposeInlineImages } from "../mail-compose-html";
import { adaptEmailColors, cssHasRemoteUrl, darkenCssColor, darkenTextColor, stripCssTrackers } from "../mail-html";
import { sanitizeUntrustedEmailHtml } from "../sanitize-email-html";

/** The reader adapts colors on sanitized markup, so the tests do too. */
function adapt(html: string, options: { isDark: boolean; canvasColor?: string }): string {
  return adaptEmailColors(sanitizeUntrustedEmailHtml(html, { profile: "reader" }), options);
}

it("decodes folded base64 when replacing an inline image with its CID", () => {
  const result = extractComposeInlineImages('<img src="data:image/png;base64,+/ 8=">', () => "logo");
  expect(result.html).toContain("cid:logo");
  expect(result.images[0]?.content).toEqual(new Uint8Array([251, 255]));
});

/** WCAG 2 contrast ratio between two #rrggbb colors. */
function contrast(first: string, second: string): number {
  const luminance = (hex: string) => {
    const [r = 0, g = 0, b = 0] = (hex.slice(1).match(/../g) ?? []).map((pair) => {
      const value = Number.parseInt(pair, 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (light! + 0.05) / (dark! + 0.05);
}

const grayHex = (value: number) => `#${value.toString(16).padStart(2, "0").repeat(3)}`;

/** Trimmed from a real Gmail-forwarded ChatGPT newsletter: inline styles, bgcolor, a white logo plate, black pill buttons, gray footer. */
const NEWSLETTER_HTML = `<div dir="ltr"><div class="gmail_quote"><div dir="ltr" bgcolor="#FFFFFF" style="background-color:#ffffff">
<div style="display:none;color:#fff;opacity:0">Fresh ways to create.</div>
<table width="100%" bgcolor="#FFFFFF" style="background-color:#ffffff"><tbody><tr><td align="center">
<a href="https://example.com/home" style="display:inline-block;background-color:#ffffff;background-image:linear-gradient(#ffffff,#ffffff);border-radius:12px;padding:4px"><img alt="" src="cid:logo" width="103" style="display:block;background-color:#ffffff;border-radius:10px"></a>
<h1 style="margin:0;color:#0d0d0d;font-family:&#39;OpenAI Sans&#39;,Helvetica,Arial,sans-serif;font-size:30px">We’ve been busy. Here’s what’s new.</h1>
<p style="margin:0;color:#0d0d0d">From bringing your imagination to life.</p>
<a href="https://example.com/try" style="background-color:#000000;padding:12px 24px;color:#ffffff;border:1px solid #000000;border-radius:24px">Try Images</a>
<table bgcolor="#FFFFFF" style="background-color:#ffffff;border:1px solid #e5e7eb;border-radius:16px"><tbody><tr><td style="padding:16px">
<h2 style="color:#0d0d0d">New photo. Wrong decade.</h2><p style="color:#191919">Try big ’80s hair.</p>
</td></tr></tbody></table>
<a href="https://example.com/useful" style="background-color:#f3f3f3;border:1px solid #ffffff;color:#0d0d0d">Useful</a>
<table><tbody><tr><td style="background-color:#ededed;border-radius:12px;padding:24px">
<span style="font-size:10px;color:#000">OpenAI</span> <a href="https://example.com/unsubscribe" style="color:#898a8d">Unsubscribe</a>
</td></tr></tbody></table>
</td></tr></tbody></table></div></div></div>`;

function renderNewsletter(isDark: boolean): string {
  return adapt(NEWSLETTER_HTML, { isDark });
}


describe("darkenCssColor", () => {
  it("maps white onto the dark canvas and black onto the dark text color", () => {
    expect(darkenCssColor("#ffffff")).toBe("#1a1a1a");
    expect(darkenCssColor("#FFF")).toBe("#1a1a1a");
    expect(darkenCssColor("white")).toBe("#1a1a1a");
    expect(darkenCssColor("rgb(255, 255, 255)")).toBe("#1a1a1a");
    expect(darkenCssColor("#000000")).toBe("#e0e0e0");
    expect(darkenCssColor("black")).toBe("#e0e0e0");
    expect(darkenCssColor("windowtext")).toBe("#e0e0e0");
  });

  it("keeps alpha", () => {
    expect(darkenCssColor("rgba(0, 0, 0, 0.5)")).toBe("rgba(224, 224, 224, 0.5)");
    expect(darkenCssColor("#ffffff80")).toBe("rgba(26, 26, 26, 0.502)");
  });

  it.each(["currentColor", "inherit", "transparent", "hsl(0 0% 100%)", "red"])(
    "leaves %s untouched",
    (token) => {
      expect(darkenCssColor(token)).toBe(token);
    },
  );

  it("reverses lightness order across the gray ramp, so no fg/bg pair can swap into dark-on-dark", () => {
    const darkened = Array.from({ length: 52 }, (_, index) => darkenCssColor(grayHex(index * 5)));
    for (let index = 1; index < darkened.length; index += 1) {
      expect(Number.parseInt(darkened[index]!.slice(1, 3), 16)).toBeLessThanOrEqual(
        Number.parseInt(darkened[index - 1]!.slice(1, 3), 16),
      );
    }
  });

  it("keeps hue for brand colors", () => {
    const [r = 0, g = 0, b = 0] = (darkenCssColor("#e8f0fe").slice(1).match(/../g) ?? []).map(
      (pair) => Number.parseInt(pair, 16),
    );
    expect(b).toBeGreaterThan(r);
    expect(b).toBeGreaterThan(g);
  });

  it.each([
    ["headline", "#0d0d0d", "#ffffff"],
    ["card body", "#191919", "#ffffff"],
    ["pill button", "#ffffff", "#000000"],
    ["feedback chip", "#0d0d0d", "#f3f3f3"],
    ["footer", "#000000", "#ededed"],
  ])("keeps the %s at AAA contrast", (_label, foreground, background) => {
    expect(contrast(darkenTextColor(foreground, background), darkenCssColor(background))).toBeGreaterThanOrEqual(7);
  });

  it.each([
    ["blue link", "#1a73e8", "#ffffff"],
    ["muted footer link", "#898a8d", "#ededed"],
    ["white on a saturated button", "#ffffff", "#ff5a00"],
    ["pale text on white", "#dddddd", "#ffffff"],
  ])("lifts %s to at least AA contrast where plain inversion falls short", (_label, foreground, background) => {
    expect(contrast(darkenTextColor(foreground, background), darkenCssColor(background))).toBeGreaterThanOrEqual(4.5);
  });
});


describe("adaptEmailColors", () => {
  it("translates a designed newsletter instead of leaving black text on the dark canvas", () => {
    const processed = renderNewsletter(true);
    const withoutImages = processed.replace(/<img\b[^>]*>/gi, "");

    expect(withoutImages).not.toMatch(/#fff(?:fff)?\b|#ededed|#f3f3f3|#0d0d0d|#191919|#000(?:000)?\b/i);
    expect(processed).toContain(`color:${darkenTextColor("#0d0d0d")}`);
    expect(processed).toContain(`color:${darkenTextColor("#ffffff", "#000000")}`);
    expect(processed).toContain(`background-color:${darkenCssColor("#000000")}`);
    expect(processed).toContain(`bgcolor="${darkenCssColor("#FFFFFF")}"`);
    expect(processed).toContain(`linear-gradient(${darkenCssColor("#ffffff")},${darkenCssColor("#ffffff")})`);
    expect(processed).toContain(`border:1px solid ${darkenCssColor("#e5e7eb")}`);
    expect(processed).toContain("font-family:&#39;OpenAI Sans&#39;,Helvetica,Arial,sans-serif");
  });

  it("translates text against the background it inherits from an ancestor", () => {
    const processed = adapt(`<table><tr><td style="background-color:#ff5a00"><p><span style="color:#ffffff">Sale</span></p></td></tr></table><p style="color:#ffffff">Outside</p>`, { isDark: true });

    expect(processed).toContain(`color:${darkenTextColor("#ffffff", "#ff5a00")}`);
    expect(processed).toContain(`color:${darkenTextColor("#ffffff", "#ffffff")}`);
    expect(darkenTextColor("#ffffff", "#ff5a00")).not.toBe(darkenTextColor("#ffffff", "#ffffff"));
  });

  it("keeps image plates as sent so dark logos stay visible", () => {
    expect(renderNewsletter(true)).toMatch(/<img[^>]*background-color:#ffffff/);
  });

  it("translates class colors in style blocks and leaves url() values alone", () => {
    const processed = adapt(`<style>.h{color:#0d0d0d;background:url(cid:white-bg) #ffffff}</style><h1 class="h">Hi</h1>`, { isDark: true });

    expect(processed).toContain(`.h{color:${darkenTextColor("#0d0d0d")};background:url(cid:white-bg) #1a1a1a}`);
  });

  it("translates white onto a custom canvas", () => {
    expect(adapt(`<p style="background:#ffffff">Hi</p>`, { isDark: true, canvasColor: "#1f1f1f" })).toContain("background:#1f1f1f");
  });

  it("translates legacy font colors", () => {
    const processed = adapt(`<font color="#333333">Hi</font>`, { isDark: true });

    expect(processed).toContain(`color="${darkenTextColor("#333333")}"`);
  });

  it("leaves mail with its own dark styles to those styles", () => {
    const html = `<style>.t{color:#000}@media (prefers-color-scheme: dark){.t{color:#fff}}</style><p class="t" style="background:#ffffff">Hi</p>`;
    const processed = adapt(html, { isDark: true });

    expect(processed).toContain(".t{color:#000}");
    expect(processed).toContain("background:#ffffff");
  });

  it("leaves colors as sent in light mode", () => {
    expect(renderNewsletter(false)).toContain("color:#0d0d0d");
    expect(renderNewsletter(false)).toContain('bgcolor="#FFFFFF"');
  });

  it("strips the mail's own dark styles in light mode, including media type prefixes", () => {
    const processed = adapt(`<style>.t{color:#000}@media screen and (prefers-color-scheme: dark){.t{color:#fff}}</style><p class="t">Hi</p>`, { isDark: false });

    expect(processed).toContain(".t{color:#000}");
    expect(processed).not.toContain("prefers-color-scheme");
  });

  it("applies the mail's own dark styles in dark mode, whatever the system's scheme", () => {
    const processed = adapt(`<style>@media (prefers-color-scheme: dark){.t{color:#fff}}@media (prefers-color-scheme: light){.t{color:#000}}</style><p class="t">Hi (prefers-color-scheme: dark)</p>`, { isDark: true });

    expect(processed).toContain("@media (min-width:0px){.t{color:#fff}}@media (max-width:0px){.t{color:#000}}");
    expect(processed).toContain("Hi (prefers-color-scheme: dark)</p>");
  });

});

describe("CSS remote content and trackers", () => {
  it("counts only image URLs as remote content", () => {
    expect(cssHasRemoteUrl(".a{background:url(https://cdn.example/bg.png)}")).toBe(true);
    expect(cssHasRemoteUrl(".a{background:url(cid:bg)}")).toBe(false);
    expect(cssHasRemoteUrl("@import url(https://cdn.example/x.css);@font-face{src:url(https://cdn.example/f.woff)}")).toBe(false);
    expect(cssHasRemoteUrl('.a{background-image:image-set("https://cdn.example/a.png" 1x)}')).toBe(true);
  });

  it("replaces known trackers, escaped or in image-set(), and reports each host", () => {
    const hosts: string[] = [];
    const css =
      '.a{background:url(https://mail\\74 rack.io/trace/mail/b.png)}.b{background-image:image-set("https://mailtrack.io/trace/mail/d" 1x)}.c{background:url(https://cdn.example/bg.png)}';
    const stripped = stripCssTrackers(css, (host) => hosts.push(host));

    expect(stripped).not.toMatch(/mailtrack|\\74/);
    expect(stripped).toContain("url(https://cdn.example/bg.png)");
    expect(hosts).toEqual(["mailtrack.io", "mailtrack.io"]);
    expect(stripCssTrackers(".c{color:red}")).toBe(".c{color:red}");
  });
});
