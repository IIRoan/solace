// Adapted from Aster Mail (github.com/Aster-Privacy/Aster-Mail), Copyright (c) 2026 Aster Communications Inc., AGPL-3.0-or-later; see packages/mail-reader/NOTICE.
import { describe, expect, it } from "@jest/globals";

import { markQuotedHistory } from "./quotes";

const flat = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

function parse(html: string): HTMLElement {
  return new DOMParser().parseFromString(html, "text/html").body;
}

function run(html: string) {
  const body = parse(html);
  const before = body.innerHTML;
  const marked = markQuotedHistory(body);
  const quotes = Array.from(body.querySelectorAll("[data-solace-quote]"));
  const clone = body.cloneNode(true) as HTMLElement;
  clone.querySelectorAll("[data-solace-quote]").forEach((el) => el.remove());
  return {
    body,
    before,
    marked,
    nested: body.querySelectorAll("[data-solace-quote] [data-solace-quote]").length,
    quoted: quotes.map((el) => flat(el.textContent)).join(" | "),
    visible: flat(clone.textContent),
  };
}

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const plain = (lines: string[]) => `<div>${lines.map(escapeHtml).join("<br>")}</div>`;

const REPLY = "Thanks, that works for me.";
const OUR_REPLY = "Our earlier reply text.";
const ORIGINAL = "Original question from Bob.";
const SENT_REPLY = [
  `<div>${OUR_REPLY}</div><br><br>`,
  '<div class="aster_quote">',
  '<div class="aster_quote_attr">On Mon, Dec 14, 2026 at 9:00 AM, Bob &lt;bob@example.com&gt; wrote:</div>',
  `<blockquote class="aster_quote_body"><div>${ORIGINAL}</div></blockquote>`,
  "</div>",
].join("");
const ATTRIBUTION = "On Thursday, November 26th, 2026 at 6:21 PM, Sam Rivera &lt;sam@example.com&gt; wrote:";
const BORDER = "border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0cm 0cm 0cm";

type Case = [name: string, html: string, shown: string[], hidden: string[]];

const folded: Case[] = [
  ["gmail_quote", `<p>New message</p><div class="gmail_quote"><p>Old quoted message</p></div>`, ["New message"], ["Old quoted message"]],
  ["blockquote type=cite", `<p>Reply text</p><blockquote type="cite"><p>Original</p></blockquote>`, ["Reply text"], ["Original"]],
  ["gmail_extra", `<p>Hi!</p><div class="gmail_extra">On date, person wrote:<br><blockquote>Older</blockquote></div>`, ["Hi!"], ["person wrote:", "Older"]],
  [
    "Solace reply with rule and blockquote",
    '<p>Reply with <strong>formatting</strong></p><ul><li>one</li></ul><p></p><hr><p>On 6/23/2026, alice@example.com wrote:</p><blockquote><p>Original</p></blockquote>',
    ["Reply with formatting", "one"],
    ["alice@example.com wrote:", "Original"],
  ],
  ["Solace forward", "<p>See below</p><hr><p>Forwarded message from bob@example.com:</p><p>Original body</p>", ["See below"], ["Forwarded message from", "Original body"]],
  [
    "Thunderbird attribution with its quote",
    '<p>Fine by me.</p><div class="moz-cite-prefix">On 1/12/2026 10:00, Mara wrote:<br></div><blockquote type="cite" cite="mid:x"><p>Old</p></blockquote>',
    ["Fine by me."],
    ["Mara wrote:", "Old"],
  ],
  ["reply ending in the attribution line", "<div>Thanks, see you there.<br>On Mon, Mara wrote:</div><blockquote>Old</blockquote>", ["Thanks, see you there."], ["Old"]],
  ["the Solace composer's quote", '<p>Yes</p><div><p>On 1 Dec 2026, Mara &lt;mara@example.com&gt; wrote:</p></div><div data-quoted-html><p>Old</p></div>', ["Yes"], ["Mara", "Old"]],
  [
    "Outlook ruled header and everything under it",
    '<div>Agreed.</div><div><hr tabindex="-1"><div id="divRplyFwdMsg"><b>Van:</b> Mara</div><div>Old</div>loose old</div><p>Kept</p>',
    ["Agreed.", "Kept"],
    ["Van: Mara", "Old", "loose old"],
  ],
  [
    "markup a browser repairs",
    '<style>.gmail_quote{color:red}</style><!-- <div class="gmail_quote"> --><p title="a > b">Hi<p>On Mon, Mara wrote:<blockquote>Old</blockquote><p>Bye',
    ["Hi", "Bye"],
    ["Mara wrote:", "Old"],
  ],
  ["a signature after the quote", "<div>Reply</div><div>On Mon, 1 Jun 2026, Ann &lt;ann@example.com&gt; wrote:</div><blockquote>old</blockquote><div>Sent from my phone</div>", ["Reply", "Sent from my phone"], ["old"]],
  ["hr#stopSpelling", '<div>Sure.</div><hr id="stopSpelling"><div>Earlier mail</div>', ["Sure."], ["Earlier mail"]],
  ["Apple forward", '<div>FYI</div><div>Begin forwarded message:</div><br><blockquote type="cite"><div><b>From:</b> Ann</div><div>Body</div></blockquote>', ["FYI"], ["Begin forwarded message:", "Body"]],
  ["named gmx quote", '<p>Reply</p><div name="quote">Old</div>', ["Reply"], ["Old"]],

  // Aster: Proton quote wrappers.
  [
    "proton forward keeps the reply",
    `<div>FYI.</div><div>Sent from Proton Mail for iOS.</div><div class="protonmail_quote">-------- Original Message --------<br>On Wednesday, 08/12/26 at 08:50, Ann &lt;ann@example.com&gt; wrote:<br><br><blockquote class="protonmail_quote">Test</blockquote></div>`,
    ["FYI.", "Sent from Proton Mail for iOS."],
    ["-------- Original Message --------", "Test"],
  ],
  [
    "proton reply with its signature block",
    `<div>Acknowledged.</div><div class="protonmail_signature_block">Sent from Proton Mail for iOS.</div><div class="protonmail_quote">-------- Original Message --------<br>On Tuesday, 08/11/26 at 15:12, sam@example.com wrote:<br><br><blockquote class="protonmail_quote">Hello<br><br>Testing for reference.<br><br>Regards.</blockquote></div>`,
    ["Acknowledged.", "Sent from Proton Mail for iOS."],
    ["Testing for reference.", "Regards."],
  ],
  [
    "proton signature written inside the wrapper stays with the reply",
    `<div>Hello!</div><div class="protonmail_quote">Sent with <a href="https://example.com">Proton Mail</a> secure email.<br><br>On Wednesday, July 22nd, 2026 at 1:14 PM, ann@example.com &lt;ann@example.com&gt; wrote:<br><br><blockquote class="protonmail_quote">Hello from the team!</blockquote></div>`,
    ["Hello!", "Sent with Proton Mail secure email."],
    ["wrote:", "Hello from the team!"],
  ],
  ["proton quote without a blockquote", `<div>Here you go.</div><div class="protonmail_quote">-------- Original Message --------<div>Nested original body.</div></div>`, ["Here you go."], ["Nested original body."]],
  [
    "proton forward with From and Subject",
    `<div>See below.</div><div class="protonmail_signature_block">Sent with Proton Mail secure email.</div><br><div class="protonmail_quote">------- Forwarded Message -------<br>From: Sam &lt;sam@example.com&gt;<br>Subject: Plans<br><br><blockquote class="protonmail_quote" type="cite"><div>The forwarded body.</div></blockquote></div>`,
    ["See below.", "Sent with Proton Mail secure email."],
    ["From: Sam", "The forwarded body."],
  ],
  ["a rule before a proton quote", `<div>howdy</div><hr><div class="protonmail_quote">${ATTRIBUTION}<br><br><blockquote class="protonmail_quote" type="cite"><div>hello</div></blockquote></div>`, ["howdy"], ["wrote:", "hello"]],
  ["an image-only reply", `<div><img src="cid:note@example.com" alt=""></div><div class="protonmail_quote">-------- Original Message --------<br><blockquote class="protonmail_quote">Quoted original.</blockquote></div>`, [], ["Quoted original."]],

  // Aster: plain-text markers and wrapper quotes.
  [
    "forward marker under a note",
    `<div>See the message below.</div><div>---------- Forwarded message ---------</div><div>From: Someone &lt;a@example.com&gt;</div><div>Subject: Hi</div><div>The quoted original body.</div>`,
    ["See the message below."],
    ["Forwarded message", "The quoted original body."],
  ],
  ["gmail_quote under a note", `<div dir="ltr">Here you go, see below.</div><div class="gmail_quote">---------- Forwarded message ---------<br><div>Quoted history.</div></div>`, ["Here you go, see below."], ["Quoted history."]],
  ["attribution and blockquote under a reply", `<div>${REPLY}</div><div>On Mon, Jan 1, 2026 at 9:00 AM Someone &lt;a@example.com&gt; wrote:</div><blockquote>Old thread content.</blockquote>`, [REPLY], ["Old thread content."]],
  [
    "reply under an Original Message marker without a wrapper",
    `<div>Acknowledged.</div><div>-------- Original Message --------</div><div>On Tue, sam@example.com wrote:</div><blockquote class="protonmail_quote" type="cite">Testing for reference.</blockquote>`,
    ["Acknowledged."],
    ["Original Message", "Testing for reference."],
  ],
  ["attribution with a linked address", `<div>Sounds good.</div><div>On 12 Aug 2026, at 08:50, Ann &lt;<a href="mailto:ann@example.com">ann@example.com</a>&gt; wrote:</div><blockquote type="cite">The original body.</blockquote>`, ["Sounds good."], ["The original body."]],

  // Aster: incoming replies quoting a thread.
  [
    "gmail_quote container",
    `<div dir="ltr">${REPLY}</div><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">On Tue, Dec 15, 2026 at 10:00 AM Adam &lt;adam@example.com&gt; wrote:<br></div><blockquote class="gmail_quote">${SENT_REPLY}</blockquote></div>`,
    [REPLY],
    [OUR_REPLY, ORIGINAL],
  ],
  [
    "cite blockquote holding only the attribution",
    `<div dir="ltr">${REPLY}</div><div dir="ltr"><br><blockquote type="cite">On Dec 15, 2026, at 10:00, Adam &lt;adam@example.com&gt; wrote:<br><br></blockquote></div><blockquote type="cite"><div dir="ltr">${SENT_REPLY}</div></blockquote>`,
    [REPLY],
    [OUR_REPLY, ORIGINAL],
  ],
  [
    "Outlook header block under a top border",
    `<div class="WordSection1"><p class="MsoNormal">${REPLY}</p><p class="MsoNormal">&nbsp;</p><div><div style="${BORDER}"><p class="MsoNormal"><b>From:</b> Adam &lt;adam@example.com&gt;<br><b>Sent:</b> Tuesday, December 15, 2026 10:00 AM<br><b>To:</b> Bob<br><b>Subject:</b> RE: Plans</p></div></div><p class="MsoNormal">&nbsp;</p><div>${SENT_REPLY}</div></div>`,
    [REPLY],
    ["Subject: RE: Plans", OUR_REPLY, ORIGINAL],
  ],
  [
    "divRplyFwdMsg after a rule",
    `<div dir="ltr"><div>${REPLY}</div></div><div id="appendonsend"></div><hr style="display:inline-block;width:98%" tabindex="-1"><div id="divRplyFwdMsg" dir="ltr"><font><b>From:</b> Adam<br><b>Sent:</b> Tuesday<br><b>Subject:</b> Re: Plans</font></div><div>${SENT_REPLY}</div>`,
    [REPLY],
    [OUR_REPLY, ORIGINAL],
  ],
  ["moz-cite-prefix", `<p>${REPLY}</p><div class="moz-cite-prefix">On 12/15/26 10:00 AM, Adam wrote:<br></div><blockquote type="cite" cite="mid:abc@example.com">${SENT_REPLY}</blockquote>`, [REPLY], [OUR_REPLY, ORIGINAL]],
  [
    "yahoo_quoted",
    `<div>${REPLY}</div><div id="yahoo_quoted_1234" class="yahoo_quoted"><div><div>On Tuesday, December 15, 2026 at 10:00:00 AM EST, Adam &lt;adam@example.com&gt; wrote:</div><div><br></div><div>${SENT_REPLY}</div></div></div>`,
    [REPLY],
    [OUR_REPLY, ORIGINAL],
  ],
  [
    "quote inside extra wrapper divs",
    `<div><div style="font-family:Arial"><div>${REPLY}</div><div><br></div><div><div>On Tue, Dec 15, 2026 at 10:00 AM Adam &lt;adam@example.com&gt; wrote:</div><blockquote style="margin:0 0 0 .8ex">${SENT_REPLY}</blockquote></div></div></div>`,
    [REPLY],
    [OUR_REPLY, ORIGINAL],
  ],
  [
    "plain-text reply with nested quoted lines",
    plain([REPLY, "", "On Tue, Dec 15, 2026 at 10:00 AM Adam <adam@example.com> wrote:", `> ${OUR_REPLY}`, ">", "> On Mon, Dec 14, 2026 at 9:00 AM, Bob <bob@example.com> wrote:", `>> ${ORIGINAL}`]),
    [REPLY],
    [OUR_REPLY, ORIGINAL],
  ],
  [
    "plain-text reply under an Original Message header",
    plain([REPLY, "", "-----Original Message-----", "From: Adam <adam@example.com>", "Sent: Tuesday, December 15, 2026 10:00 AM", "To: Bob <bob@example.com>", "Subject: RE: Plans", "", OUR_REPLY, "", "On Mon, Dec 14, 2026 at 9:00 AM, Bob <bob@example.com> wrote:", `> ${ORIGINAL}`]),
    [REPLY],
    ["Original Message", OUR_REPLY, ORIGINAL],
  ],
  ["our own sent reply", `<div>${REPLY}</div>${SENT_REPLY}`, [REPLY, OUR_REPLY], [ORIGINAL]],

  // Aster: localized attributions, header blocks and reply layouts.
  ...[
    "Am 07.10.2026 um 14:03 schrieb Max Muster <max@example.com>:",
    "Le mer. 7 oct. 2026 à 14:03, Jean Dupont <jean@example.com> a écrit :",
    "El mié, 7 oct 2026 a las 14:03, Ana <ana@example.com> escribió:",
    "Il giorno mer 7 ott 2026 alle ore 14:03 Luca <luca@example.com> ha scritto:",
    "Em qua., 7 de out. de 2026 às 14:03, Rui <rui@example.com> escreveu:",
    "Op wo 7 okt 2026 om 14:03 schreef Jan <jan@example.com>:",
    "Den ons 7 okt. 2026 kl 14:03 skrev Erik <erik@example.com>:",
    "W dniu 7.10.2026 o 14:03, Jan Kowalski <jan@example.com> pisze:",
    "7 окт. 2026 г., в 14:03, Иван <ivan@example.com> написал(а):",
    "Li <li@example.com> 于2026年10月7日周三 14:03写道：",
    "2026년 10월 7일 (수) 오후 2:03, Kim <kim@example.com>님이 작성:",
  ].map((line): Case => [`localized attribution ${line.slice(0, 12)}`, plain(["Reply body here.", "", line, "> earlier text", "> more"]), ["Reply body here."], ["earlier text"]]),
  ["localized HTML attribution", '<div>Danke!</div><div class="x">Am 07.10.2026 um 14:03 schrieb Max &lt;max@example.com&gt;:<br></div><blockquote>alt</blockquote>', ["Danke!"], ["alt"]],
  [
    "plain-text header block under a separator",
    plain(["Confirmed for Friday.", "", "________________________________", "From: Someone <a@example.com>", "Sent: Tuesday, October 6, 2026 9:00 AM", "To: Me <b@example.com>", "Subject: Friday", "", "older request"]),
    ["Confirmed for Friday."],
    ["____", "older request"],
  ],
  ["German header block", plain(["Passt.", "", "Von: Max <max@example.com>", "Gesendet: Dienstag, 6. Oktober 2026 09:00", "An: Ich", "Betreff: Termin", "", "alte Nachricht"]), ["Passt."], ["alte Nachricht"]],
  ["bottom-posted reply", plain(["On Tue, Oct 6, 2026 at 9:00 AM Someone <a@example.com> wrote:", "> Can you make Friday?", "> Let me know.", "", "Yes, Friday works."]), ["Yes, Friday works."], ["Can you make Friday?"]],
  ["signature after a plain quote", plain(["Sounds good.", "", "On Tue, Oct 6, 2026 at 9:00 AM Someone <a@example.com> wrote:", "> earlier text", "", "-- ", "Jordan, Example Inc."]), ["Sounds good.", "Jordan, Example Inc."], ["earlier text"]],
  ["trailing quote run without attribution", plain(["Agreed.", "", "> earlier one", "> earlier two"]), ["Agreed."], ["earlier one", "earlier two"]],
  ["nested attribution inside a wrapper", '<div dir="ltr"><div>Top reply.</div><div><br></div><div class="q"><div>On Tue, Oct 6, 2026 at 9:00 AM Someone &lt;a@example.com&gt; wrote:<br></div><blockquote>older</blockquote></div></div>', ["Top reply."], ["older"]],
  ["quote inside preformatted text", "<pre>Sounds good.\n\nOn Tue, Oct 6, 2026 at 9:00 AM Someone &lt;a@example.com&gt; wrote:\n&gt; earlier text\n&gt; more text\n</pre>", ["Sounds good."], ["wrote:", "earlier text"]],
  ["quote inside a table cell", "<table><tr><td><div>Cell reply.</div><div>On Tue, Oct 6, 2026 at 9:00 AM Someone &lt;a@example.com&gt; wrote:</div><blockquote>older</blockquote></td></tr></table>", ["Cell reply."], ["older"]],
  ["quote sharing a paragraph with the reply", plain(["Sounds good.", "Thanks", "On Tue, Oct 6, 2026 at 2:59 AM Someone <a@example.com> wrote:", "> earlier text", "> more earlier text"]), ["Sounds good.", "Thanks"], ["wrote:", "earlier text"]],
  ["attribution wrapped onto a second line", plain(["Works for me.", "", "On Wed, Oct 7, 2026, 3:16 AM, Dr.-Ing. Someone Long <a@example.com>", "wrote:", "> earlier text"]), ["Works for me."], ["wrote:", "earlier text"]],
  [
    "plain-text alternative of a provider reply",
    plain(["howdy", "", "Sent with Proton Mail secure email.", "", "On Thursday, November 26th, 2026 at 6:21 PM, Sam Rivera <sam@example.com> wrote:", "", "> hello", ">", "> Sam"]),
    ["howdy", "Sent with Proton Mail secure email."],
    ["hello"],
  ],

  // Proton: selectors and the Outlook separator.
  [
    "Word separator with a trailing footer outside it",
    `<div class="WordSection1"><p>Original email content</p><div style="${BORDER}"><p><b>From:</b> sender@example.com</p></div><p>Previous message body</p></div><div id="avg-signature">Scanned for viruses.</div>`,
    ["Original email content", "Scanned for viruses."],
    ["From: sender@example.com", "Previous message body"],
  ],
  ["Outlook 2007 separator colour", `<div><p>My reply</p><div style="border:none;border-top:solid #B5C4DF 1.0pt;padding:3.0pt 0cm 0cm 0cm"><p><b>From:</b> sender@example.com</p></div><p>Previous message content</p></div>`, ["My reply"], ["Previous message content"]],
  ["logical-property separator", `<div><p>My reply</p><div style="border:none;border-block-start:solid #B5C4DF 1.0pt;padding-block:3.0pt 0cm;padding-inline:0"><p><b>From:</b> sender@example.com</p></div><p>Previous message body</p></div>`, ["My reply"], ["Previous message body"]],
  ["separator alone in its wrapper", `<div class="WordSection1"><p>Original email content</p><p>&nbsp;</p><div><div style="${BORDER}"><p><b>From:</b> sender@example.com</p></div></div><p>Previous message body</p></div>`, ["Original email content"], ["Previous message body"]],
  ["French From header with a no-break space", `<div><p>My reply</p><div style="${BORDER}"><p><b>De\u00a0:</b> sender@example.com</p></div><p>Previous message body</p></div>`, ["My reply"], ["Previous message body"]],
  [
    "Windows Mail separator",
    `<div><p>My reply</p><div style="padding-top: 5px; border-top-color: rgb(229, 229, 229); border-top-width: 1px; border-top-style: solid;"><p><b>From:</b> sender@example.com</p></div><p>Previous message body</p></div>`,
    ["My reply"],
    ["Previous message body"],
  ],
  [
    "inner gmail_quote, not the forward container",
    `<div dir="ltr"><div class="gmail_quote gmail_quote_container"><div>Here is the message I wanted to forward.</div><div class="gmail_quote"><div class="gmail_attr">---------- Forwarded message ---------<br>From: Someone</div><p>Original forwarded body</p></div></div></div>`,
    ["Here is the message I wanted to forward."],
    ["Forwarded message", "Original forwarded body"],
  ],
  [
    "Outlook separator inside a cite blockquote",
    `<div><p>My reply</p><blockquote type="cite"><div style="${BORDER}"><p><b>From:</b> sender@example.com</p></div><p>Quoted body</p></blockquote></div>`,
    ["My reply"],
    ["Quoted body"],
  ],
  [
    "Outlook separator inside a proton quote",
    `<div><p>My reply</p><div class="protonmail_quote"><div style="${BORDER}"><p><b>From:</b> sender@example.com</p></div><p>Quoted body</p></div></div>`,
    ["My reply"],
    ["From: sender@example.com", "Quoted body"],
  ],
  ["sibling proton quotes", `Email content<div class="protonmail_quote">blockquote1</div><div class="protonmail_quote">blockquote2</div>`, ["Email content"], ["blockquote1", "blockquote2"]],
  ["text after a proton quote", `Email content<div class="protonmail_quote">blockquote1</div>text after blockquote`, ["Email content", "text after blockquote"], ["blockquote1"]],
];

const unmarked: [name: string, html: string][] = [
  ["no quote markers", "<p>Hello world</p>"],
  ["a mail that is only a gmail_quote", `<div class="gmail_quote"><p>Everything</p></div>`],
  ["rich text lists", "<p>Hello</p><ul><li>alpha</li><li>beta</li></ul>"],
  ["the ruled lines of a newsletter", "<h1>News</h1><hr><p>From the editors: a busy month.</p><hr><p>On Monday we ship.</p>"],
  ["a blockquote nobody is credited with", "<p>I like this line</p><blockquote>One surface.</blockquote>"],
  ["a forward that is the whole mail", `<div dir="ltr"><br></div><div class="gmail_quote">---------- Forwarded message ---------<br>From: Someone &lt;a@example.com&gt;<br><br><div>The forwarded text.</div></div>`],
  ["an in-app forward that is the whole mail", `<div class="aster_quote">---------- Forwarded message ---------<br><div>In-app forwarded body.</div></div>`],
  ["a plain-text forward that is the whole mail", `<div>---------- Forwarded message ---------<br>From: Someone &lt;a@example.com&gt;<br>Subject: Hi<br>The plain forwarded body.</div>`],
  ["a reply that is only quoted history", `<div>On Mon, Jan 1, 2026 at 9:00 AM Someone &lt;a@example.com&gt; wrote:</div><blockquote>The entire prior conversation.</blockquote>`],
  ["a Thunderbird quote that is the whole mail", `<div class="moz-cite-prefix">On 01/01/2026 9:00 AM, Kim wrote:<br></div><blockquote type="cite">Original message content.</blockquote>`],
  ["a proton quote that is the whole mail", `<div class="protonmail_quote">-------- Original Message --------<br>On Wednesday, 08/12/26 at 08:50, Ann &lt;ann@example.com&gt; wrote:<br><blockquote class="protonmail_quote">The forwarded body.</blockquote></div>`],
  ["a yahoo forward that is the whole mail", `<div class="yahoo_quoted"><div>---------- Forwarded message ---------</div><div>The forwarded text.</div></div>`],
  ["text that only mentions header words", "<div>From: the planning team</div><div>Subject: the offsite agenda is attached below.</div><div>Bob wrote: the venue is booked.</div><div>See you on Friday.</div>"],
  ["a lone From line", plain(["From: the team, with thanks.", "See you soon.", "Subject to change."])],
  ["interleaved inline replies", plain(["Answers inline.", "", "On Tue, Oct 6, 2026 at 9:00 AM Someone <a@example.com> wrote:", "> Can you make Friday?", "", "Yes, Friday works.", "", "> And bring the slides?", "", "Will do."])],
  ["a sentence ending in wrote", plain(["Based on what you wrote:", "the plan is fine.", "One more thing."])],
  ["a sentence starting with On", plain(["On reflection, I agree.", "We should ship it.", "Thanks."])],
  ["a plain quote with no reply", plain(["On Tue, Oct 6, 2026 at 9:00 AM Someone <a@example.com> wrote:", "> only quoted text"])],
  ["a preformatted quote with no reply", "<pre>On Mon, Oct 5, 2026 Someone wrote:\n&gt; only quote\n</pre>"],
  ["a horizontal rule in the reply body", `<div>howdy</div><hr><div>Agenda</div>`],
  ["an Outlook-style border with no From header", `<div><p>My note about borders</p><div style="${BORDER}"><p>Just a styled divider</p></div><p>More of my own content</p></div>`],
  ["a quote hidden next to an only-hidden preview", `<div style="display:none">hidden preview</div><blockquote type="cite">Only quote</blockquote>`],
];

describe("markQuotedHistory", () => {
  it.each(folded)("folds %s", (_name, html, shown, hidden) => {
    const result = run(html);
    expect(result.marked).toBe(true);
    expect(result.nested).toBe(0);
    for (const text of shown) expect(result.visible).toContain(text);
    for (const text of hidden) {
      expect(result.quoted).toContain(text);
      expect(result.visible).not.toContain(text);
    }
  });

  it.each(unmarked)("leaves %s alone", (_name, html) => {
    const result = run(html);
    expect(result.marked).toBe(false);
    expect(result.body.innerHTML).toBe(result.before);
  });

  it("marks one element in place and wraps a run of siblings in a new div", () => {
    const element = run('<p>Hi</p><div class="gmail_quote">Old</div>');
    expect(element.body.querySelector(".gmail_quote")?.getAttribute("data-solace-quote")).toBe("");
    const wrapped = run(plain(["Agreed.", "", "> earlier one", "> earlier two"]));
    const wrapper = wrapped.body.querySelector("[data-solace-quote]");
    expect(wrapper?.tagName).toBe("DIV");
    expect(wrapper?.attributes.length).toBe(1);
  });

  it("keeps only the outermost quote marked", () => {
    const result = run(`<p>Hi</p><blockquote type="cite">Outer<blockquote type="cite">Inner</blockquote></blockquote>`);
    expect(result.body.querySelectorAll("[data-solace-quote]")).toHaveLength(1);
  });

  it("ignores marks the sender wrote", () => {
    const result = run("<div data-solace-quote>Everything</div>");
    expect(result.marked).toBe(false);
    expect(result.body.querySelector("[data-solace-quote]")).toBeNull();
  });

  it("gives the same result when run again", () => {
    const html = `<div>FYI.</div><div class="protonmail_signature_block">Sent from a phone.</div><div class="protonmail_quote">-------- Original Message --------<br><blockquote class="protonmail_quote">Test</blockquote></div>`;
    const body = parse(html);
    markQuotedHistory(body);
    const once = body.innerHTML;
    markQuotedHistory(body);
    expect(body.innerHTML).toBe(once);
  });

  const LONG = 64 * 1024;
  const spaces = " ".repeat(LONG);
  /** Browsers cap nesting near 512 and jsdom walks nodes slowly, so hostile sizes stay small enough for jsdom. */
  const DEPTH = 400;
  it.each([
    ["open comments", "<!--".repeat(50_000)],
    ["open tags", '<div a="'.repeat(20_000)],
    ["unmatched closing tags in deep markup", "<div>".repeat(DEPTH) + "</p>".repeat(10_000)],
    ["line breaks before quotes", "<br>".repeat(10_000) + "<blockquote>x</blockquote>".repeat(1_000)],
    ["nested quotes", "<div>On x wrote:</div><blockquote>".repeat(DEPTH)],
    ["a long From line", `<div>From${spaces}x</div>`],
    ["a long Date line", `<div>Date${spaces}*${spaces}</div>`],
    ["a dash run", `<div>${"-".repeat(LONG)}</div>`],
    ["repeated forward markers", `<div>${"---Forwarded ".repeat(LONG / 13)}</div>`],
    ["an original marker with long gaps", `<div>---${spaces}Original${spaces}</div>`],
    ["nested quotes with nothing outside", "<blockquote>On x wrote:".repeat(DEPTH)],
    ["many preformatted quote lines", `<pre>${"&gt; quoted\n".repeat(10_000)}</pre>`],
  ])("stays linear on %s", (_name, hostile) => {
    const body = parse(`<p>Hi</p><hr>${hostile}`);
    const started = performance.now();
    markQuotedHistory(body);
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});
