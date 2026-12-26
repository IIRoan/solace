import { beforeAll, describe, expect, it } from "@jest/globals";
import { TEXT_LINK_LIMIT } from "@workspace/calendar-core/mail-links";

import { prepareMailReader, type MailLinkRewrite } from "./prepare";
import type { MailReaderInput } from "./protocol";

const BASE: MailReaderInput = {
  html: "",
  appIsDark: false,
  emailAppearance: "auto",
  flipped: false,
  blockRemoteImages: false,
  blockTrackingPixels: false,
  darkCanvas: "#1a1a1a",
};

function prepare(html: string, options: Partial<MailReaderInput> & { rewriteLink?: MailLinkRewrite } = {}) {
  return prepareMailReader({ ...BASE, ...options, html });
}

function parse(html: string): Document {
  return new DOMParser().parseFromString(`<body>${html}`, "text/html");
}

describe("prepareMailReader sanitizing", () => {
  it("always sanitizes while keeping head styles and the body's own look", () => {
    const { html } = prepare(
      `<html><head><style>.a{color:red}</style><meta http-equiv="refresh" content="0;url=https://e.example"></head><body style="background-color:#ffeedd" onload="x()"><p class="a" onclick="alert(1)">Hi</p><script>alert(2)</script><a href="javascript:alert(3)">x</a><form action="https://e.example"><input name="p"></form></body></html>`,
    );
    expect(html).toContain("<style>.a{color:red}</style>");
    expect(html).toContain('<p class="a">Hi</p>');
    expect(html).toContain('data-solace-mail="" style="background-color:#ffeedd"');
    expect(html).not.toMatch(/onclick|onload|<script|javascript:|<form|<input|refresh/i);
  });

  it("drops reserved reader attributes the mail tries to set", () => {
    const { html } = prepare('<p data-solace-quote="">Hide me?</p><img data-solace-blocked="1x1" src="https://cdn.example/a.png">');
    expect(html).not.toContain("data-solace-quote");
    expect(html).not.toContain('data-solace-blocked="1x1"');
  });

  it("gives a scheme-less www link a scheme instead of dropping it", () => {
    expect(prepare('<a href="www.example.com/a">site</a>').html).toContain('href="https://www.example.com/a"');
  });

  it("returns nothing for an empty body", () => {
    expect(prepare("  ").html).toBe("");
  });
});

describe("prepareMailReader remote images", () => {
  it("replaces blocked remote images with a placeholder the size the sender gave them", () => {
    const { html, analysis } = prepare('<img src="https://cdn.example/banner.png" width="600" height="200" alt="Sale"><img src="cid:logo@x">', {
      blockRemoteImages: true,
    });
    const [banner, inline] = Array.from(parse(html).querySelectorAll("img"));
    expect(html).not.toContain("banner.png");
    expect(banner?.getAttribute("src")).toMatch(/^data:image\/svg\+xml,/);
    expect(decodeURIComponent(banner?.getAttribute("src") ?? "")).toContain('width="600" height="200"');
    expect(banner?.getAttribute("aria-label")).toBe("Image blocked: Sale");
    expect(inline?.getAttribute("src")).toBe("cid:logo@x");
    expect(analysis.hasRemoteContent).toBe(true);
  });

  it("keeps remote images once allowed and still reports them", () => {
    const { html, analysis } = prepare('<img src="https://cdn.example/banner.png">');
    expect(html).toContain('src="https://cdn.example/banner.png"');
    expect(analysis.hasRemoteContent).toBe(true);
  });

  it("removes a blocked remote background attribute", () => {
    const { html } = prepare('<table><tr><td background="https://cdn.example/bg.png">x</td></tr></table>', { blockRemoteImages: true });
    expect(html).not.toContain("bg.png");
  });

  it.each([
    ["double-quoted src", '<img src="https://x.example/a.png">'],
    ["single-quoted src", "<img src='https://x.example/a.png'>"],
    ["unquoted src", "<img src=https://x.example/a.png>"],
    ["protocol-relative src", '<img src="//x.example/a.png">'],
    ["upper-case src", '<IMG SRC="HTTPS://X.EXAMPLE/A.PNG">'],
    ["entity-encoded scheme", '<img src="https&#58;//x.example/a.png">'],
    ["whitespace before URL", '<img src=" https://x.example/a.png">'],
    ["src on its own line", '<img\nalt="a"\nsrc=\n"https://x.example/a.png">'],
    ["background attribute", '<table><tr><td background="https://x.example/bg.png">hi</td></tr></table>'],
    ["unquoted background", "<table background=//x.example/bg.png><tr><td>hi</td></tr></table>"],
    ["css url", '<div style="background:url(https://x.example/bg.png)">x</div>'],
    ["protocol-relative css url", '<div style="background:url(//x.example/bg.png)">x</div>'],
    ["entity-quoted css url", '<div style="background:url(&quot;https://x.example/bg.png&quot;)">x</div>'],
    ["style block url", "<style>.hero{background:url('https://x.example/bg.png')}</style><p>x</p>"],
    ["backslash scheme", '<img src="https:\\\\x.example/a.png">'],
  ])("reports remote content in a %s", (_label, html) => {
    expect(prepare(html, { blockTrackingPixels: true }).analysis.hasRemoteContent).toBe(true);
  });

  it.each([
    ["inline cid image", '<img src="cid:logo@x">'],
    ["data image", '<img src="data:image/png;base64,AAAA">'],
    ["link only", '<a href="https://x.example">site</a>'],
    ["data-src attribute", '<img data-src="https://x.example/a.png">'],
    ["url in text", "<p>See https://x.example/a.png or url(https://x.example)</p>"],
    ["url inside an attribute value", '<img alt="src=https://x.example/a.png" src="cid:a@x">'],
    ["script the sanitizer drops", '<script src="https://x.example/a.js"></script><p>Hi</p>'],
    ["remote stylesheet import", '<style>@import "https://x.example/a.css";</style><p>x</p>'],
    ["srcset the sanitizer drops", '<img src="cid:a@x" srcset="https://x.example/a@2x.png 2x">'],
    ["tracking pixel that gets stripped", '<img src="https://x.example/p.gif" width="1" height="1">'],
  ])("reports no remote content for a %s", (_label, html) => {
    expect(prepare(html, { blockTrackingPixels: true }).analysis.hasRemoteContent).toBe(false);
  });
});

describe("prepareMailReader trackers", () => {
  const TRACKERS =
    '<p>Hi</p><img src="https://us5.list-manage.com/track/open.php?u=1" width="600" height="200">' +
    '<img data-src="https://cdn.example/ok.png" src="https://mailtrack.io/trace/mail/a.png">' +
    '<img src="https://us5.list-manage.com/track/open.php?u=2" alt="a>b">' +
    '<img src="https://cdn.example/p.gif" width="1" height="1"><img src="cid:logo" width="1" height="1">' +
    '<table background="https://mandrillapp.com/track/open.php?u=1"><tr><td>x</td></tr></table>' +
    '<img src="https://cdn.example/banner.png" width="600">';

  it.each([false, true])("removes and counts trackers of any size, images allowed, app dark %s", (appIsDark) => {
    const { html, analysis } = prepare(TRACKERS, { blockTrackingPixels: true, appIsDark });
    expect(html).not.toMatch(/list-manage|mailtrack|mandrillapp|p\.gif|cid:logo/);
    expect(html).toContain("banner.png");
    expect(analysis.trackers).toEqual({
      count: 5,
      hosts: ["cdn.example", "mailtrack.io", "mandrillapp.com", "us5.list-manage.com"],
    });
    expect(prepare(html, { blockTrackingPixels: true }).analysis.trackers.count).toBe(0);
  });

  it("removes and counts known trackers in inline styles and style blocks, escaped or in image-set()", () => {
    const { html, analysis } = prepare(
      '<style>.a{background:url(https://mail\\74 rack.io/trace/mail/b.png)}.b{background:\\75rl("https://mailtrack.io/trace/mail/c")}' +
        '.c{background-image:image-set("https://mailtrack.io/trace/mail/d" 1x)}.d{background:url(https://cdn.example/bg.png)}</style>' +
        '<div style="background-image:url(&quot;https://mailtrack.io/trace/mail/test&quot;);color:red">x</div>',
      { blockTrackingPixels: true },
    );
    expect(html).not.toMatch(/mailtrack|\\74|\\75/);
    expect(html).toContain("url(https://cdn.example/bg.png)");
    expect(html).toContain('style="background-image:none;color:red"');
    expect(analysis.trackers).toEqual({ count: 4, hosts: ["mailtrack.io"] });
  });

  it("keeps static spacer files but still removes tiny images that could identify the reader", () => {
    const spacers =
      '<img src="https://cdn.example/fh/files/emails/spacer_11.gif" width="1" height="4">' +
      '<img src="https://cdn.example/img/blank.png" width="1" height="1">';
    const pixels =
      '<img src="https://cdn.example/spacer.gif?u=7f3a" width="1" height="1">' +
      '<img src="https://cdn.example/o/7f3a9c2e.gif" width="1" height="1">' +
      '<img src="https://cdn.example/spacer.gif.php" width="1" height="1">';
    const { html, analysis } = prepare(spacers + pixels, { blockTrackingPixels: true });
    expect(html).toContain("spacer_11.gif");
    expect(html).toContain("blank.png");
    expect(html).not.toMatch(/u=7f3a|7f3a9c2e|gif\.php/);
    expect(analysis.trackers).toEqual({ count: 3, hosts: ["cdn.example"] });
    expect(analysis.hasRemoteContent).toBe(true);
  });

  it("removes trackers in any background, across a CSS line continuation, and in hidden or zero-size pictures", () => {
    const { html, analysis } = prepare(
      '<table><tbody background="https://mailtrack.io/trace/mail/a"><tr><td>x</td></tr></tbody></table>' +
        '<style>.a{background:url("https://mailtrack.io\\\n/trace/mail/b")}</style>' +
        '<img src="https://open.example/a.gif?id=7" width="0" height="0">' +
        '<img src="https://open.example/b.gif?id=7" style="color:red; display:none !important">' +
        '<img src="https://open.example/c.gif?id=7" style="visibility:hidden">' +
        '<img class="phone" src="https://cdn.example/phone.png" style="display:none">' +
        '<img class="wide" src="https://cdn.example/wide.png" width="0" height="0">' +
        '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="0" height="20">',
      { blockTrackingPixels: true },
    );
    expect(html).not.toMatch(/mailtrack|open\.example/);
    expect(html).toContain("phone.png");
    expect(html).toContain("wide.png");
    expect(html).toContain("data:image/gif");
    expect(analysis.trackers).toEqual({ count: 5, hosts: ["mailtrack.io", "open.example"] });
  });

  it("offers to load a remote picture behind any table part", () => {
    const { html, analysis } = prepare('<table><tbody background="https://cdn.example/a.png"><tr><td>x</td></tr></tbody></table>', { blockRemoteImages: true });
    expect(html).not.toContain("cdn.example");
    expect(analysis.hasRemoteContent).toBe(true);
  });

  it("counts nothing and keeps everything when tracker blocking is off", () => {
    const { html, analysis } = prepare(TRACKERS);
    expect(analysis.trackers).toEqual({ count: 0, hosts: [] });
    expect(html).toContain("list-manage");
  });
});

describe("prepareMailReader links", () => {
  it("hands each link and its text to the rewrite and keeps the original in the title", () => {
    const seen: { href: string; text: string }[] = [];
    const { html } = prepare(
      '<a href="mailto:a@example.org?subject=x&amp;body=y" title="Sender title"><b>Write</b>  to us</a><a href="https://example.org/">site</a><a href="#top">top</a>',
      {
        rewriteLink: (link) => {
          seen.push(link);
          return link.href.startsWith("mailto:") ? "https://solace.test/mail/link#id.0" : null;
        },
      },
    );
    expect(seen).toEqual([
      { href: "mailto:a@example.org?subject=x&body=y", text: "Write to us" },
      { href: "https://example.org/", text: "site" },
    ]);
    const anchors = Array.from(parse(html).querySelectorAll("a"));
    expect(anchors[0]?.getAttribute("href")).toBe("https://solace.test/mail/link#id.0");
    expect(anchors[0]?.getAttribute("title")).toBe("mailto:a@example.org?subject=x&body=y");
    expect(anchors[0]?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(anchors[1]?.getAttribute("href")).toBe("https://example.org/");
    expect(anchors[2]?.getAttribute("href")).toBe("#top");
  });

  it("strips click trackers from every link", () => {
    const { html } = prepare('<a href="https://shop.example/p?utm_source=mail&amp;id=7&amp;fbclid=x&amp;copy=2">Shop</a>');
    expect(parse(html).querySelector("a")?.getAttribute("href")).toBe("https://shop.example/p?id=7&copy=2");
  });

  it("links addresses written as text and sends them through the rewrite", () => {
    const seen: string[] = [];
    const { html } = prepare("<p>Visit https://example.com/a?x=1&amp;y=2 or write ops@example.com.</p>", {
      rewriteLink: (link) => {
        seen.push(link.href);
        return null;
      },
    });
    expect(seen).toEqual(["https://example.com/a?x=1&y=2", "mailto:ops@example.com"]);
    expect(html).toContain('<a href="mailto:ops@example.com" target="_blank" rel="noopener noreferrer">ops@example.com</a>.');
  });

  it("links at most TEXT_LINK_LIMIT addresses per message", () => {
    const html = Array.from({ length: TEXT_LINK_LIMIT + 10 }, (_, index) => `<p>a${index}@example.org</p>`).join("");
    expect(prepare(html).html.match(/<a /g)).toHaveLength(TEXT_LINK_LIMIT);
  });

  it("leaves existing anchors, styles and markup-looking text alone", () => {
    const { html } = prepare(
      '<style>.a{background:url(https://cdn.example/x.png)}</style><a href="https://a.example">https://b.example</a><p>&lt;https://c.example&gt;</p>',
    );
    expect(html).toContain("url(https://cdn.example/x.png)");
    expect(html).not.toContain('href="https://b.example"');
    expect(html).toContain("&lt;<a href=\"https://c.example\"");
  });
});

describe("prepareMailReader layout", () => {
  it("keeps pinned boxes, pulled-out margins and viewport heights inside the reader", () => {
    const { html } = prepare(
      '<style>.bar{position:fixed;min-height:100vh}</style><div style="position:fixed;top:0">Pinned</div><p style="margin-left:-40px;text-indent:-9999px">Hidden</p><pre style="white-space:pre">code</pre><div style="height:100vh">Tall</div>',
    );
    expect(html).toContain(".bar{position:static;min-height:auto}");
    expect(html).toContain("position: static");
    expect(html).toMatch(/margin-left: 0(?:px)?;/);
    expect(html).toMatch(/text-indent: 0(?:px)?;/);
    expect(html).toContain("white-space: pre-wrap");
    expect(html).toContain("height: auto");
  });
});

describe("prepareMailReader appearance", () => {
  const SIMPLE = "<p>Hi, see you tomorrow.</p>";
  const NEWSLETTER = '<table width="600" bgcolor="#ffffff"><tr><td style="color:#111111">Weekly digest</td></tr></table>';

  it("darkens simple mail in a dark app and leaves a designed one its own colors", () => {
    expect(prepare(SIMPLE, { appIsDark: true }).analysis).toMatchObject({ designed: false, renderedDark: true });
    const newsletter = prepare(NEWSLETTER, { appIsDark: true });
    expect(newsletter.analysis).toMatchObject({ designed: true, renderedDark: false });
    expect(newsletter.html).toContain("color:#111111");
  });

  it("recolors a designed mail under the dark appearance or the reader toggle", () => {
    expect(prepare(NEWSLETTER, { appIsDark: true, emailAppearance: "dark" }).analysis.renderedDark).toBe(true);
    expect(prepare(NEWSLETTER, { appIsDark: true, flipped: true }).html).not.toContain("color:#111111");
  });

  it("treats a light-only color scheme as designed", () => {
    expect(prepare('<html><head><meta name="color-scheme" content="only light"></head><body><p>Hi</p></body></html>', { appIsDark: true }).analysis.renderedDark).toBe(false);
    expect(prepare("<style>:root{color-scheme:light only}</style><p>Hi</p>", { appIsDark: true }).analysis.designed).toBe(true);
  });

  it("never darkens in a light app", () => {
    expect(prepare(SIMPLE, { emailAppearance: "dark" }).analysis.renderedDark).toBe(false);
  });
});

describe("prepareMailReader on hostile input", () => {
  const elapsed = (work: () => unknown) => {
    const started = performance.now();
    work();
    return performance.now() - started;
  };
  // Nearly all of the time is jsdom's, so the limit is a multiple of its bare parse on this machine and never of our own code.
  let jsdomParse = 0;
  beforeAll(() => {
    const harmless = "<p>x</p>".repeat(64 * 1024);
    jsdomParse = Math.min(elapsed(() => parse(harmless)), elapsed(() => parse(harmless)));
  }, 60_000);

  it.each(["<a x", "<style>", "<img src=x", "<!--", "<table>", "a@b.co ", "On Mon, Ada wrote:<br>", '<span style="background:#fff;padding:1px">'])(
    "%j repeated stays linear",
    (unit) => {
      const html = unit.repeat(Math.ceil((64 * 1024) / unit.length));
      const limit = jsdomParse * 5;
      let fastest = Infinity;
      // A busy machine can stall one run, but slow code is slow in all three.
      for (let run = 0; run < 3 && fastest >= limit; run += 1) {
        fastest = Math.min(fastest, elapsed(() => prepare(html, { appIsDark: true, blockRemoteImages: true, blockTrackingPixels: true })));
      }
      expect(fastest).toBeLessThan(limit);
    },
    60_000,
  );

  // Browser parsers stop nesting at 512 levels; jsdom does not, so this stays below that.
  it("handles quoted history nested as deep as a browser builds it", () => {
    const { analysis } = prepare(`<p>Reply</p>${"<blockquote>On Mon, Ada wrote:".repeat(400)}`);
    expect(analysis.hasQuote).toBe(true);
  });
});
