import { describe, expect, it } from "@jest/globals";

import { isDesignedMail } from "./design";

type Options = Parameters<typeof isDesignedMail>[1];

function parse(html: string): HTMLElement {
  return new DOMParser().parseFromString(`<!DOCTYPE html><body>${html}`, "text/html").body;
}

function designed(html: string, options: Partial<Options> = {}): boolean {
  return isDesignedMail(parse(html), { bodyBackground: null, css: "", lightOnly: false, ...options });
}

describe("isDesignedMail", () => {
  it.each([
    ["paragraphs, emphasis and a link", "<p>Hi Sam,</p><p>The <b>draft</b> is <i>ready</i>, see <a href=\"https://docs.example/a\">the doc</a>.</p><p>Thanks,<br>Robin</p>"],
    ["a list", "<p>Agenda:</p><ul><li>Budget</li><li>Hiring</li></ul>"],
    ["a yellow-highlighted word", '<p>Please confirm <span style="background-color:yellow">by Friday</span>.</p>'],
    ["an inline mark with a background shorthand", '<p>Room <span style="background:#ffeb3b">4B</span> and <mark>2A</mark></p>'],
    ["a quoted Gmail reply", '<div dir="ltr">Sounds good.</div><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Mon, Jan 5, 2026 at 9:14 AM Robin &lt;robin@example.com&gt; wrote:<br></div><blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex"><div dir="ltr">Lunch on Thursday?</div></blockquote></div>'],
    ["a plain signature table", '<p>Best,</p><table cellpadding="0" cellspacing="0"><tr><td><img src="cid:logo@example.com" width="48" height="48"></td><td>Robin Vale<br>Example Ltd</td></tr></table>'],
    ["a simple data table with a shaded header", '<table border="1" width="520"><tr><th style="background:#eeeeee">Item</th><th style="background:#eeeeee">Qty</th></tr><tr><td>Pens</td><td>4</td></tr></table>'],
    ["a white wrapper", '<div style="background-color:#ffffff;color:#222"><p>See you soon.</p></div>'],
    ["one transparent cell", '<table><tr><td style="background:transparent">Note</td></tr></table>'],
  ])("leaves %s to be darkened", (_label, html) => {
    expect(designed(html)).toBe(false);
  });

  it("ignores a white or transparent body", () => {
    expect(designed("<p>Hi</p>", { bodyBackground: "#FFFFFF" })).toBe(false);
    expect(designed("<p>Hi</p>", { bodyBackground: "transparent" })).toBe(false);
  });

  it.each([
    ["a centred fixed-width newsletter", '<center><table width="600"><tr><td><h1>Spring digest</h1><p>Five things we shipped.</p></td></tr></table></center>'],
    ["an announcement in a centred column", '<div style="max-width:560px;margin:0 auto"><h1>Meet the new assistant</h1><p>Try it today.</p></div>'],
    ["a painted header and footer", '<div style="background:#10243e;color:#fff">Example Video</div><p>Your channel grew this week.</p><div style="background-color:#f2f2f2">Unsubscribe</div>'],
    ["a receipt with nested layout tables", '<table width="640"><tr><td><table><tr><td>Order 1042</td><td>€19.00</td></tr></table></td></tr></table>'],
    ["a background image", '<table><tr><td background="cid:hero@example.com">Sale</td></tr></table>'],
    ["a gradient banner", '<div style="background-image:linear-gradient(#123,#456)">Launch</div>'],
    ["a white fixed-width card", '<table width="600" bgcolor="#ffffff"><tr><td>Weekly digest</td></tr></table>'],
    ["a presentation table sized in points", '<table role="presentation" style="width:450pt"><tr><td>Statement</td></tr></table>'],
    ["zebra-striped rows", '<table><tr bgcolor="#f5f5f5"><td>A</td></tr><tr><td>B</td></tr><tr bgcolor="#f5f5f5"><td>C</td></tr></table>'],
  ])("keeps %s in its own colours", (_label, html) => {
    expect(designed(html)).toBe(true);
  });

  it("reads the body colour, the style blocks and the colour scheme", () => {
    expect(designed("<p>Hi</p>", { bodyBackground: "#f4f4f4" })).toBe(true);
    expect(designed("<p>Hi</p>", { lightOnly: true })).toBe(true);
    expect(designed("<p>Hi</p>", { css: ":root{color-scheme:light only}" })).toBe(true);
    expect(designed("<p>Hi</p>", { css: "@media only screen and (max-width:620px){.col{width:100%!important}}" })).toBe(true);
    expect(designed("<p>Hi</p>", { css: ".hero{background:#0b5394}" })).toBe(true);
    expect(designed("<p>Hi</p>", { css: "p.MsoNormal{margin:0;font-size:11pt} body{background:white}" })).toBe(false);
  });

  it("stays linear on hostile input", () => {
    const wide = parse('<div style="background:#fff;width:9px">x</div><span style="background:red">y</span>'.repeat(20_000));
    const deep = parse('<table width="1"><tr><td>'.repeat(120));
    const css = "@media @media background:".repeat(20_000);
    // jsdom's parsing takes over ten times as long as the check itself, so it stays outside the clock.
    const started = performance.now();
    isDesignedMail(wide, { bodyBackground: null, css, lightOnly: false });
    isDesignedMail(deep, { bodyBackground: null, css: "", lightOnly: false });
    expect(performance.now() - started).toBeLessThan(5000);
  }, 60_000);
});
