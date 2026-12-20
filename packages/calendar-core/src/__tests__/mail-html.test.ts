import { describe, expect, it } from "@jest/globals";
import { extractComposeInlineImages } from "../mail-compose-html";
import {
  analyzeEmailHtml,
  buildEmailContentSecurityPolicy,
  buildEmailHtmlDocument,
  darkenCssColor,
  darkenTextColor,
  processEmailHtml,
} from "../mail-html";
import { TEXT_LINK_LIMIT } from "../mail-links";

it("decodes folded base64 when replacing an inline image with its CID", () => {
  const result = extractComposeInlineImages('<img src="data:image/png;base64,+/ 8=">', () => "logo");
  expect(result.html).toContain("cid:logo");
  expect(result.images[0]?.content).toEqual(new Uint8Array([251, 255]));
});

describe("buildEmailHtmlDocument", () => {
  it("includes rich text styles for lists, links, and quotes", () => {
    const doc = buildEmailHtmlDocument({
      processedHtml: "<p>Hello</p>",
      isDark: false,
      blockRemoteImages: false,
    });

    expect(doc).toContain("list-style-type:disc");
    expect(doc).toContain("list-style-type:decimal");
    expect(doc).toContain("text-decoration:underline");
    expect(doc).toContain("text-decoration:line-through");
    expect(doc).toContain("border-left:3px solid");
  });

  it("keeps the message on its padding, whatever the mail's own body and div rules say", () => {
    const options = { processedHtml: "<style>body,div{padding:0!important}</style><p>Hello</p>", isDark: false, blockRemoteImages: false };

    expect(buildEmailHtmlDocument(options)).toContain("padding:16px 20px!important");
    expect(buildEmailHtmlDocument({ ...options, padding: "20px" })).toContain("padding:20px!important");
    expect(buildEmailHtmlDocument(options)).toMatch(/Hello<\/p><\/div><style>html:root\{color-scheme:light!important\}html,html body\{/);
    // A style tag behind the last paragraph must not bring its bottom margin back.
    expect(buildEmailHtmlDocument(options)).toContain("p:has(+style:last-child){margin:0}");
  });

  it("scrolls a wide mail sideways on the web and leaves scaling to the native host", () => {
    const options = { processedHtml: "<p>Hello</p>", isDark: false, blockRemoteImages: false };

    expect(buildEmailHtmlDocument(options)).toContain("html{overflow:auto hidden!important}");
    expect(buildEmailHtmlDocument({ ...options, mobileViewport: true })).toContain("html{overflow:hidden!important}");
    expect(buildEmailHtmlDocument({ ...options, mobileViewport: true })).not.toContain("width:auto!important;min-width");
  });

  it("renders list markup in the email body", () => {
    const doc = buildEmailHtmlDocument({
      processedHtml: "<ul><li>one</li><li>two</li></ul>",
      isDark: false,
      blockRemoteImages: false,
    });

    expect(doc).toContain("<ul><li>one</li><li>two</li></ul>");
  });

  it("avoids body word-break that crushes table column min-content width", () => {
    const doc = buildEmailHtmlDocument({
      processedHtml: "<table><tr><th>Qty</th><th>Total</th></tr></table>",
      isDark: false,
      blockRemoteImages: false,
    });

    expect(doc).toMatch(/body\{[^}]*overflow-wrap:break-word/);
    expect(doc).not.toMatch(/body\{[^}]*overflow-wrap:anywhere/);
    expect(doc).not.toMatch(/body\{[^}]*word-break:break-word/);
    expect(doc).toContain("td,th{overflow-wrap:break-word;word-break:normal}");
    expect(doc).toContain("pre{white-space:pre-wrap");
  });

  it("locks mobile viewport zoom so the native scroller can own pinch-zoom", () => {
    const doc = buildEmailHtmlDocument({
      processedHtml: "<p>Hello</p>",
      isDark: false,
      blockRemoteImages: false,
      mobileViewport: true,
    });

    expect(doc).toContain(
      'content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no"',
    );
  });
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
  return processEmailHtml({ html: NEWSLETTER_HTML, isDark, blockTrackingPixels: false });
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

describe("processEmailHtml dark translation", () => {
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
    const processed = processEmailHtml({
      html: `<table><tr><td style="background-color:#ff5a00"><p><span style="color:#ffffff">Sale</span></p></td></tr></table><p style="color:#ffffff">Outside</p>`,
      isDark: true,
      blockTrackingPixels: false,
    });

    expect(processed).toContain(`color:${darkenTextColor("#ffffff", "#ff5a00")}`);
    expect(processed).toContain(`color:${darkenTextColor("#ffffff", "#ffffff")}`);
    expect(darkenTextColor("#ffffff", "#ff5a00")).not.toBe(darkenTextColor("#ffffff", "#ffffff"));
  });

  it("keeps image plates as sent so dark logos stay visible", () => {
    expect(renderNewsletter(true)).toMatch(/<img[^>]*background-color:#ffffff/);
  });

  it("translates class colors in style blocks and leaves url() values alone", () => {
    const processed = processEmailHtml({
      html: `<html><head><style>.h{color:#0d0d0d;background:url(cid:white-bg) #ffffff}</style></head><body><h1 class="h">Hi</h1></body></html>`,
      isDark: true,
      blockTrackingPixels: false,
    });

    expect(processed).toContain(`.h{color:${darkenTextColor("#0d0d0d")};background:url(cid:white-bg) #1a1a1a}`);
  });

  it("translates white onto a custom canvas and paints the page with it", () => {
    const options = { isDark: true, canvasColor: "#1f1f1f" };
    const processed = processEmailHtml({
      ...options,
      html: `<p style="background:#ffffff">Hi</p>`,
      blockTrackingPixels: false,
    });
    const doc = buildEmailHtmlDocument({ ...options, processedHtml: processed, blockRemoteImages: false });

    expect(processed).toContain("background:#1f1f1f");
    expect(doc).toContain("body{background:#1f1f1f;");
  });

  it("translates legacy font colors", () => {
    const processed = processEmailHtml({
      html: `<font color="#333333">Hi</font>`,
      isDark: true,
      blockTrackingPixels: false,
    });

    expect(processed).toContain(`color="${darkenTextColor("#333333")}"`);
  });

  it("leaves mail with its own dark styles to those styles", () => {
    const html = `<style>.t{color:#000}@media (prefers-color-scheme: dark){.t{color:#fff}}</style><p class="t" style="background:#ffffff">Hi</p>`;
    const processed = processEmailHtml({ html, isDark: true, blockTrackingPixels: false });

    expect(processed).toContain(".t{color:#000}");
    expect(processed).toContain("background:#ffffff");
  });

  it("leaves colors as sent in light mode", () => {
    expect(renderNewsletter(false)).toContain("color:#0d0d0d");
    expect(renderNewsletter(false)).toContain('bgcolor="#FFFFFF"');
  });
});

describe("email document CSP", () => {
  const cspOf = (doc: string) =>
    doc.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/)?.[1] ?? null;

  it.each([true, false])("always emits a script-free CSP (blockRemoteImages=%s)", (blockRemoteImages) => {
    const doc = buildEmailHtmlDocument({
      processedHtml: "<p>Hello</p>",
      isDark: false,
      blockRemoteImages,
    });
    const csp = cspOf(doc);

    expect(csp).not.toBeNull();
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'none'");
    expect(csp).toContain("style-src 'unsafe-inline'");
    expect(csp).toContain("font-src data:");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.indexOf("<style>"));
    expect(doc).toContain('<meta name="referrer" content="no-referrer">');
  });

  it("allows remote images only when the user opted in", () => {
    expect(buildEmailContentSecurityPolicy(false)).toContain("img-src data: blob: cid:;");
    expect(buildEmailContentSecurityPolicy(false)).not.toContain("https:");
    expect(buildEmailContentSecurityPolicy(true)).toContain("img-src data: blob: cid: https: http:;");
  });
});

describe("processEmailHtml", () => {
  it("always sanitizes while keeping head styles for the reader", () => {
    const processed = processEmailHtml({
      html: `<html><head><style>.a{color:red}</style><meta http-equiv="refresh" content="0;url=https://e.test"></head><body><p class="a" onclick="alert(1)">Hi</p><script>alert(2)</script><a href="javascript:alert(3)">x</a><form action="https://e.test"><input name="p"></form></body></html>`,
      isDark: false,
      blockTrackingPixels: false,
    });

    expect(processed).toContain("<style>.a{color:red}</style>");
    expect(processed).toContain('<p class="a">Hi</p>');
    expect(processed).not.toMatch(/onclick|<script|javascript:|<form|<input|refresh/i);
  });

  it("strips remote images when remote content is blocked", () => {
    const processed = processEmailHtml({
      html: `<img src="https://example.com/banner.png"><img src="cid:logo@x">`,
      isDark: false,
      blockTrackingPixels: false,
      blockRemoteImages: true,
    });

    expect(processed).not.toContain("banner.png");
    expect(processed).toContain("cid:logo@x");
  });

  it("strips the mail's own dark styles in light mode, including media type prefixes", () => {
    const processed = processEmailHtml({
      html: `<style>.t{color:#000}@media screen and (prefers-color-scheme: dark){.t{color:#fff}}</style><p class="t">Hi</p>`,
      isDark: false,
      blockTrackingPixels: false,
    });

    expect(processed).toContain(".t{color:#000}");
    expect(processed).not.toContain("prefers-color-scheme");
  });

  it("applies the mail's own dark styles in dark mode, whatever the system's scheme", () => {
    const processed = processEmailHtml({
      html: `<style>@media (prefers-color-scheme: dark){.t{color:#fff}}@media (prefers-color-scheme: light){.t{color:#000}}</style><p class="t">Hi (prefers-color-scheme: dark)</p>`,
      isDark: true,
      blockTrackingPixels: false,
    });

    expect(processed).toContain("@media (min-width:0px){.t{color:#fff}}@media (max-width:0px){.t{color:#000}}");
    expect(processed).toContain("Hi (prefers-color-scheme: dark)</p>");
  });

  it("strips 1x1 tracking pixels when enabled", () => {
    const html = `<p>Hi</p><img src="https://example.com/p.gif" width="1" height="1" /><img src="https://example.com/banner.png" width="640" height="200" />`;
    const processed = processEmailHtml({
      html,
      isDark: true,
      blockTrackingPixels: true,
    });

    expect(processed).not.toContain("p.gif");
    expect(processed).toContain("banner.png");
  });
});

describe("processEmailHtml frame flattening", () => {
  const flatten = (html: string, isDark = false) =>
    processEmailHtml({ html, isDark, blockTrackingPixels: false, flattenFrame: true });
  const RESET = "background:none!important";

  it("takes off a near-white canvas, its border and its gutters down to the content", () => {
    const processed = flatten(
      '<div style="display:none">Preview</div><table bgcolor="#f4f4f4"><tbody><tr><td style="padding:40px"><table style="border:1px solid #eee;background:#fff"><tbody><tr><td style="padding:24px"><h1>Hi</h1><p>Text</p></td></tr></tbody></table></td></tr></tbody></table>',
    );

    expect(processed.split(RESET)).toHaveLength(9);
    expect(processed).toContain('style="padding:24px;background:none!important');
    expect(processed).toContain("<h1>Hi</h1><p>Text</p>");
    expect(processed).toContain("html body{background:transparent!important}");
  });

  it("stops at the first element that holds text or several blocks", () => {
    const processed = flatten('<div>Hello<table bgcolor="#fff"><tbody><tr><td>Cell</td></tr></tbody></table></div>');

    expect(processed.split(RESET)).toHaveLength(2);
    expect(processed).toContain('<table bgcolor="#fff">');
  });

  it("hands a colored canvas to the page", () => {
    expect(flatten('<table style="background-color:#0b57d0"><tbody><tr><td><p style="color:#fff">A</p><p>B</p></td></tr></tbody></table>')).toContain(
      "html body{background:#0b57d0!important}",
    );
  });

  it("reads the canvas from class and body rules", () => {
    expect(flatten('<style>.page{background:#123456}</style><div class="page"><p>A</p><p>B</p></div>')).toContain(
      "html body{background:#123456!important}",
    );
    expect(flatten("<style>body{background:#f6f6f6!important}</style><div><p>A</p><p>B</p></div>")).toContain(
      "html body{background:transparent!important}",
    );
  });

  it("leaves a background image and everything inside it alone", () => {
    const processed = flatten(
      '<div style="background:url(https://example.com/sky.png)"><div style="background:#fff"><p>A</p><p>B</p></div></div>',
    );

    expect(processed).not.toContain(RESET);
  });

  it("leaves a background it cannot read alone", () => {
    expect(flatten('<div style="background:rebeccapurple"><p>A</p><p>B</p></div>')).not.toContain(RESET);
  });

  it("flattens mail with its own dark colors only when its dark canvas is near black", () => {
    const mail = (dark: string) =>
      `<style>body{background:#fff!important}@media (prefers-color-scheme:dark){body,.page{background:${dark}!important}}</style><table class="page" bgcolor="#ffffff" style="background:#fff"><tbody><tr><td><p>A</p><p>B</p></td></tr></tbody></table>`;

    expect(flatten(mail("#111111"), true)).toContain(RESET);
    expect(flatten(mail("#fafafa"), true)).not.toContain(RESET);
    expect(flatten(mail("#111111"), false)).toContain("html body{background:transparent!important}");
  });

  it("keeps text readable against a canvas it darkened", () => {
    const processed = flatten('<table bgcolor="#0b1f4d"><tbody><tr><td><p style="color:#fff">A</p><p>B</p></td></tr></tbody></table>', true);

    expect(processed).not.toContain('color:#fff"');
    expect(processed).toMatch(/html body\{background:#[0-9a-f]{6}!important\}/);
  });

  it("drops heights taken from the frame, which grows with its content", () => {
    expect(flatten('<style>.a{min-height:100vh}</style><div style="height:50dvh"><p>A</p><p>B</p></div>')).not.toMatch(/\d[dsl]?vh/);
  });

  it("leaves mail untouched without the option", () => {
    expect(processEmailHtml({ html: '<table bgcolor="#f4f4f4"><tbody><tr><td>A</td></tr></tbody></table>', isDark: false, blockTrackingPixels: false })).not.toContain(RESET);
  });

  it("stays fast on hostile nesting and unclosed rules", () => {
    const started = Date.now();
    flatten(`<style>${"@media (prefers-color-scheme:dark){".repeat(20_000)}</style><p>A</p>`, true);
    flatten(`<style>${"@media x{".repeat(20_000)}</style>${"<div>".repeat(5_000)}<p>A</p>`);
    expect(Date.now() - started).toBeLessThan(4_000);
  });
});

describe("processEmailHtml link rewrite", () => {
  it("hands each link and its text to rewriteLink and keeps the original in the title", () => {
    const seen: { href: string; text: string }[] = [];
    const processed = processEmailHtml({
      html: '<a href="mailto:a@example.org?subject=x&amp;body=y" title="Sender title"><b>Write</b>  to us</a><a href="https://example.org/">site</a>',
      isDark: false,
      blockTrackingPixels: false,
      rewriteLink: (link) => {
        seen.push(link);
        return link.href.startsWith("mailto:") ? "https://solace.test/mail/link#id.0" : null;
      },
    });

    expect(seen).toEqual([
      { href: "mailto:a@example.org?subject=x&body=y", text: "Write to us" },
      { href: "https://example.org/", text: "site" },
    ]);
    expect(processed).toContain('href="https://solace.test/mail/link#id.0"');
    expect(processed).toContain('title="mailto:a@example.org?subject=x&amp;body=y"');
    expect(processed).not.toContain("Sender title");
    expect(processed).toContain('href="https://example.org/"');
  });

  it("keeps a legacy `&name=` query key literal when it decodes the href", () => {
    const hrefs: string[] = [];
    processEmailHtml({
      html: '<a href="https://example.org/?view=1&tab=inbox&amp;lt=2">x</a>',
      isDark: false,
      blockTrackingPixels: false,
      rewriteLink: ({ href }) => {
        hrefs.push(href);
        return null;
      },
    });
    expect(hrefs).toEqual(["https://example.org/?view=1&tab=inbox&lt=2"]);
  });
});

describe("processEmailHtml tracking parameters", () => {
  it("strips click trackers from every link and re-escapes the query", () => {
    const processed = processEmailHtml({
      html: '<a href="https://shop.example/p?utm_source=mail&amp;id=7&amp;fbclid=x&amp;copy=2">Shop</a><a href="https://example.org/">Plain</a>',
      isDark: false,
      blockTrackingPixels: false,
    });

    expect(processed).toContain('href="https://shop.example/p?id=7&amp;copy=2"');
    expect(processed).not.toMatch(/utm_source|fbclid/);
    expect(processed).toContain('href="https://example.org/"');
  });
});

describe("known trackers", () => {
  const TRACKERS =
    '<p>Hi</p><img src="https://us5.list-manage.com/track/open.php?u=1" width="600" height="200">' +
    '<img data-src="https://cdn.example/ok.png" src="https://mailtrack.io/trace/mail/a.png">' +
    '<img src="https://us5.list-manage.com/track/open.php?u=2" alt="a>b">' +
    '<img src="https://cdn.example/p.gif" width="1" height="1"><img src="cid:logo" width="1" height="1">' +
    '<table background="https://mandrillapp.com/track/open.php?u=1"><tr><td>x</td></tr></table>' +
    '<img src="https://cdn.example/banner.png" width="600">';

  it.each([false, true])("agrees with the renderer on blocked trackers in dark mode %s", (isDark) => {
    const options = { html: TRACKERS, isDark, blockTrackingPixels: true };
    const analysis = analyzeEmailHtml(options);
    expect(analysis.trackers.count).toBe(5);
    const rendered = processEmailHtml(options);
    expect(rendered).toContain("banner.png");
    expect(rendered).not.toMatch(/list-manage|mailtrack|mandrillapp|p\.gif|cid:logo/);
    expect(analyzeEmailHtml({ ...options, html: rendered }).trackers.count).toBe(0);
  });

  it("removes known trackers of any size even when remote images are allowed", () => {
    const processed = processEmailHtml({ html: TRACKERS, isDark: false, blockTrackingPixels: true, blockRemoteImages: false });

    expect(processed).not.toMatch(/list-manage|mailtrack|mandrillapp|p\.gif|cid:logo/);
    expect(processed).toContain("banner.png");
    expect(processed).toContain("<table>");
  });

  it("counts remote trackers once per image and lists unique hosts", () => {
    expect(analyzeEmailHtml({ html: TRACKERS, isDark: true, blockTrackingPixels: true })).toEqual(
      analyzeEmailHtml({ html: TRACKERS, isDark: false, blockTrackingPixels: true }),
    );
    expect(analyzeEmailHtml({ html: TRACKERS, isDark: false, blockTrackingPixels: true })).toEqual({
      hasRemoteContent: true,
      trackers: {
        count: 5,
        hosts: ["cdn.example", "mailtrack.io", "mandrillapp.com", "us5.list-manage.com"],
      },
    });
  });

  it("removes and counts known trackers in inline styles and style blocks, escaped or in image-set()", () => {
    const html =
      '<style>.a{background:url(https://mail\\74 rack.io/trace/mail/b.png)}.b{background:\\75rl("https://mailtrack.io/trace/mail/c")}' +
      '.c{background-image:image-set("https://mailtrack.io/trace/mail/d" 1x)}.d{background:url(https://cdn.example/bg.png)}</style>' +
      '<div style="background-image:url(&quot;https://mailtrack.io/trace/mail/test&quot;);color:red">x</div>';
    const processed = processEmailHtml({ html, isDark: false, blockTrackingPixels: true, blockRemoteImages: false });

    expect(processed).not.toMatch(/mailtrack|\\74|\\75/);
    expect(processed).toContain("url(https://cdn.example/bg.png)");
    expect(processed).toContain('style="background-image:none;color:red"');
    expect(analyzeEmailHtml({ html, isDark: false, blockTrackingPixels: true }).trackers).toEqual({
      count: 4,
      hosts: ["mailtrack.io"],
    });
  });

  it("leaves no known tracker in CSS however the style blocks and attributes interleave", () => {
    const html =
      '<style>.a{background:url(https://mailtrack.io/trace/mail/a)}</style><p style="background:url(https://mailtrack.io/trace/mail/b)">' +
      '<style>.b{background:url(https://mailtrack.io/trace/mail/c)}</style>x</p>';
    const processed = processEmailHtml({ html, isDark: false, blockTrackingPixels: true, blockRemoteImages: false });

    expect(processed).not.toContain("mailtrack");
    expect(processEmailHtml({ html: processed, isDark: false, blockTrackingPixels: true, blockRemoteImages: false })).toBe(processed);
    expect(analyzeEmailHtml({ html, isDark: false, blockTrackingPixels: true }).trackers.count).toBe(3);
  });

  it("counts nothing when tracker blocking is off", () => {
    const result = analyzeEmailHtml({ html: TRACKERS, isDark: false, blockTrackingPixels: false });
    expect(result.trackers).toEqual({ count: 0, hosts: [] });
    expect(processEmailHtml({ html: TRACKERS, isDark: false, blockTrackingPixels: false })).toContain("list-manage");
  });
});

describe("processEmailHtml plain-text links", () => {
  const OPENS = ' target="_blank" rel="noopener noreferrer"';
  const process = (html: string, rewriteLink?: (link: { href: string; text: string }) => string | null) =>
    processEmailHtml({ html, isDark: false, blockTrackingPixels: false, rewriteLink });

  it("links addresses written as text and sends them through the link rewrite", () => {
    const seen: string[] = [];
    const processed = process("<p>Visit https://example.com/a?x=1&amp;y=2 or write ops@example.com.</p>", (link) => {
      seen.push(link.href);
      return null;
    });
    expect(processed).toContain(`<a href="https://example.com/a?x=1&amp;y=2"${OPENS}>https://example.com/a?x=1&amp;y=2</a>`);
    expect(processed).toContain(`<a href="mailto:ops@example.com"${OPENS}>ops@example.com</a>.`);
    expect(seen).toEqual(["https://example.com/a?x=1&y=2", "mailto:ops@example.com"]);
  });

  it("keeps every character reference in a text run it links", () => {
    const processed = process("<p>We&rsquo;re &mdash; help@shop.example &copy; &#1605;&nbsp;x</p><p>https://shop.example/?id=1&amp;sol=2&tab=3</p>");
    expect(processed).toContain("We\u2019re \u2014 <a");
    expect(processed).toContain("\u00a9 \u0645\u00a0x");
    expect(processed).toContain('href="https://shop.example/?id=1&amp;sol=2&amp;tab=3"');
  });

  it("links at most TEXT_LINK_LIMIT addresses per message", () => {
    const html = Array.from({ length: TEXT_LINK_LIMIT + 10 }, (_, index) => `<p>a${index}@example.org</p>`).join("");
    expect(process(html).match(/<a /g)).toHaveLength(TEXT_LINK_LIMIT);
  });

  it("leaves existing anchors, styles and markup-looking text alone", () => {
    const processed = process(
      '<style>.a{background:url(https://cdn.example/x.png)}</style><a href="https://a.example">https://b.example</a><p>&lt;https://c.example&gt;&nbsp;&nbsp;x</p>',
    );
    expect(processed).toContain("url(https://cdn.example/x.png)");
    expect(processed).not.toContain('href="https://b.example"');
    expect(processed).toContain(`&lt;<a href="https://c.example"${OPENS}>https://c.example</a>&gt;`);
    expect(processed).not.toContain("<https://c.example>");
  });
});
