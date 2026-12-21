// Adapted from Aster Mail (github.com/Aster-Privacy/Aster-Mail), Copyright (c) 2026 Aster Communications Inc., AGPL-3.0-or-later; see packages/mail-reader/NOTICE.
import { describe, expect, it } from "@jest/globals";

import { isDesignedMail } from "./design";

const OFFICE_STYLE =
  'p.MsoNormal, li.MsoNormal, div.MsoNormal { margin:0cm; font-size:11.0pt; font-family:"Calibri",sans-serif; }' +
  "a:link, span.MsoHyperlink { mso-style-priority:99; color:#0563C1; text-decoration:underline; }";

function officeEmail(word: string): string {
  return (
    '<div class="WordSection1"><p class="MsoNormal">Hi Sam,</p>' +
    `<p class="MsoNormal">Thanks for sending the minutes over. The venue for next month is confirmed and the ${word} is in the shared folder.</p>` +
    '<p class="MsoNormal">Could you check the catering numbers before Friday? We still need the final count for the afternoon session.</p>' +
    '<p class="MsoNormal">Best regards,</p><p class="MsoNormal">Alex</p></div>'
  );
}

function designed(html: string, bodyBackground: string | null = null, css = OFFICE_STYLE): boolean {
  const root = new DOMParser().parseFromString(`<body>${html}`, "text/html").body;
  return isDesignedMail(root, { bodyBackground, css, lightOnly: false });
}

describe("isDesignedMail", () => {
  it.each([
    ["one white span", '<span style="background:white">agenda</span>'],
    ["a yellow highlighted word", '<span style="background:#FFFF00;mso-highlight:yellow">agenda</span>'],
    ["highlights written with mark and font", '<mark style="background-color:rgb(255, 242, 0)">agenda</mark> <font style="background-color:#ffffff">notes</font>'],
    ["a highlight whose padding is all zero lengths", '<span style="background:#ffff00;padding:0 0px 0.0em 0%">agenda</span>'],
  ])("adapts a plain office mail with %s", (_label, word) => {
    expect(designed(officeEmail(word))).toBe(false);
  });

  it("adapts a plain mail with one short paragraph on a tinted background", () => {
    expect(designed(officeEmail("agenda") + '<p class="MsoNormal" style="background:#f2f2f2">Sent from a mobile</p>')).toBe(false);
  });

  it("does not treat a white body background as a design", () => {
    expect(designed(officeEmail("agenda"), "#ffffff")).toBe(false);
  });

  it("keeps a table layout painted with bgcolor", () => {
    expect(
      designed('<table role="presentation"><tr><td bgcolor="#f4f4f4" align="center"><h1>Spring collection</h1><p>New arrivals for the season are now in store.</p></td></tr></table>'),
    ).toBe(true);
  });

  it("keeps a mail with a colored body background", () => {
    expect(designed("<p>Your weekly summary is ready.</p><p>Three new tasks were added.</p>", "#f4f4f4")).toBe(true);
  });

  it("keeps a mail whose content sits in a painted div", () => {
    expect(designed('<div style="background-color:#0b3d91;color:#ffffff"><p>Your weekly summary is ready.</p><p>Three new tasks were added.</p></div>')).toBe(true);
  });

  it("keeps a full-width colored section", () => {
    expect(
      designed('<div style="background-color:#ffcc00;padding:24px;width:100%">Big sale</div><p>Everything in the spring range is reduced this weekend only, with free delivery on orders over twenty pounds.</p>'),
    ).toBe(true);
  });

  it("keeps a button styled on a link", () => {
    expect(
      designed('<p>Confirm your address to finish setting up the account.</p><p><a href="https://example.com/confirm" style="background-color:#2563eb;color:#ffffff;padding:12px 24px;display:inline-block">Confirm</a></p>'),
    ).toBe(true);
  });

  it("keeps fixed-width tables, stacked tables, centered cards and stylesheet backgrounds", () => {
    expect(designed('<table><tr><td style="width:600px">Digest</td></tr></table>')).toBe(true);
    expect(designed("<table></table><table></table><table></table>")).toBe(true);
    expect(designed('<div style="max-width:600px;margin:0 auto">Card</div>')).toBe(true);
    expect(designed("<p>Hi</p>", null, ".hero{background:#123456}")).toBe(true);
  });

  it("checks a long malformed padding value without stalling", () => {
    const padding = "0." + "000.".repeat(20000) + "x";
    const started = performance.now();
    expect(designed(`<p>Hi <span style="background:#ffff00;padding:${padding}">Sam</span></p>`, null, "")).toBe(true);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
