import { describe, expect, it } from "@jest/globals";
import { sanitizeUntrustedEmailHtml } from "@workspace/calendar-core/sanitize-email-html";

import { prepareMailReader } from "./prepare";
import { markQuotedHistory, QUOTE_ATTRIBUTE } from "./quotes";

const MARKED = `[${QUOTE_ATTRIBUTE}]`;

function squash(text: string | null): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

function parseBody(markup: string): HTMLElement {
  return new DOMParser().parseFromString(`<!DOCTYPE html><body>${markup}`, "text/html").body;
}

/** Runs the reader's sanitizer first, so fixtures only rely on markup that survives it. */
function mark(html: string) {
  const body = parseBody(sanitizeUntrustedEmailHtml(html, { profile: "reader" }));
  const marked = markQuotedHistory(body);
  const shown: string[] = [];
  const hidden: string[] = [];
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    (node.parentElement?.closest(MARKED) ? hidden : shown).push(node.textContent ?? "");
  }
  return { marked, body, shown: squash(shown.join(" ")), hidden: squash(hidden.join(" ")) };
}

function timed(run: () => void): number {
  const started = performance.now();
  run();
  return performance.now() - started;
}

const SAM = "Sam Rivera &lt;sam@example.com&gt;";

describe("markQuotedHistory client containers", () => {
  it("hides a Gmail quote with its attribution and keeps the reply and signature", () => {
    const { marked, shown, hidden } = mark(
      `<div dir="ltr">Sounds good, see you Thursday.<br clear="all"><div><br></div><span class="gmail_signature_prefix">-- </span><div dir="ltr" class="gmail_signature">Ada Lane<br>Example Ltd</div></div><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">On Tue, 15 Dec 2026 at 09:12, ${SAM} wrote:<br></div><blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex"><div dir="ltr">Are we still on for Thursday?</div></blockquote></div>`,
    );
    expect(marked).toBe(true);
    expect(shown).toBe("Sounds good, see you Thursday. -- Ada Lane Example Ltd");
    expect(hidden).toBe("On Tue, 15 Dec 2026 at 09:12, Sam Rivera <sam@example.com> wrote: Are we still on for Thursday?");
  });

  it("keeps a reply written inside a Gmail quote wrapper visible", () => {
    const { shown, hidden } = mark(
      `<div class="gmail_quote">Thanks, done.<br><br><div class="gmail_attr">On Tue, 15 Dec 2026 at 09:12, ${SAM} wrote:<br></div><blockquote class="gmail_quote">Please file the report.</blockquote></div>`,
    );
    expect(shown).toBe("Thanks, done.");
    expect(hidden).toContain("Please file the report.");
  });

  it("hides a Gmail forward but keeps the note above it", () => {
    const { shown, hidden } = mark(
      `<div dir="ltr">FYI, see below.<br><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">---------- Forwarded message ---------<br>From: <strong class="gmail_sendername" dir="auto">Sam Rivera</strong> <span dir="auto">&lt;sam@example.com&gt;</span><br>Date: Tue, 15 Dec 2026 at 09:12<br>Subject: Venue booking<br>To: Ada Lane &lt;ada@example.org&gt;<br></div><br><br><div dir="ltr">The venue is booked for Friday.</div></div></div>`,
    );
    expect(shown).toBe("FYI, see below.");
    expect(hidden).toMatch(/^---------- Forwarded message.*booked for Friday\.$/);
  });

  it("hides Apple Mail quotes whether the attribution is inside or above the blockquote", () => {
    const inside = mark(
      `<div>Works for me.</div><div><br><blockquote type="cite"><div>On 15 Dec 2026, at 09:12, ${SAM} wrote:</div><br class="Apple-interchange-newline"><div><div>Lunch at noon?</div></div></blockquote></div><br>`,
    );
    expect(inside.shown).toBe("Works for me.");
    const above = mark(`<div>Works for me.</div><div><br></div><div>On 15 Dec 2026, at 09:12, ${SAM} wrote:</div><br><blockquote type="cite"><div>Lunch at noon?</div></blockquote>`);
    expect(above.shown).toBe("Works for me.");
    expect(above.hidden).toBe("On 15 Dec 2026, at 09:12, Sam Rivera <sam@example.com> wrote: Lunch at noon?");
  });

  it("hides the split attribution and quote that iOS Mail sends", () => {
    const { shown, hidden } = mark(
      `<div dir="ltr">On my way.</div><div dir="ltr"><br><blockquote type="cite">On 15 Dec 2026, at 09:12, ${SAM} wrote:<br><br></blockquote></div><blockquote type="cite"><div dir="ltr">Where are you?</div></blockquote>`,
    );
    expect(shown).toBe("On my way.");
    expect(hidden).toContain("Where are you?");
  });

  it("hides Thunderbird replies and forwards", () => {
    const reply = mark(`<p>Agreed, ship it.</p><div class="moz-cite-prefix">On 15/12/2026 09:12, Sam Rivera wrote:<br></div><blockquote type="cite" cite="mid:a1@example.com"><p>Ready to ship?</p></blockquote>`);
    expect(reply.shown).toBe("Agreed, ship it.");
    expect(reply.hidden).toBe("On 15/12/2026 09:12, Sam Rivera wrote: Ready to ship?");
    const forward = mark(
      `<p>Passing this on.</p><div class="moz-forward-container"><br><br>-------- Forwarded Message --------<table class="moz-email-headers-table"><tbody><tr><th>Subject:</th><td>Rota</td></tr><tr><th>Date:</th><td>Tue, 15 Dec 2026 09:12:00 +0100</td></tr><tr><th>From:</th><td>${SAM}</td></tr></tbody></table><br><p>New rota attached.</p></div>`,
    );
    expect(forward.shown).toBe("Passing this on.");
    expect(forward.hidden).toContain("New rota attached.");
  });

  it("hides Outlook desktop history after the top-bordered header block", () => {
    const { shown, hidden } = mark(
      `<div class="WordSection1"><p class="MsoNormal">Thanks, I'll review it today.</p><p class="MsoNormal">&nbsp;</p><p class="MsoNormal">Ada</p><p class="MsoNormal">&nbsp;</p><div><div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0cm 0cm 0cm"><p class="MsoNormal"><b>From:</b> ${SAM}<br><b>Sent:</b> Tuesday, 15 December 2026 09:12<br><b>To:</b> Ada Lane &lt;ada@example.org&gt;<br><b>Subject:</b> Draft budget</p></div></div><p class="MsoNormal">&nbsp;</p><p class="MsoNormal">Please review the draft budget.</p></div>`,
    );
    expect(shown).toBe("Thanks, I'll review it today. Ada");
    expect(hidden).toMatch(/^From: Sam Rivera.*Please review the draft budget\.$/);
  });

  it("hides Outlook on the web history together with its reply rule", () => {
    const { body, shown } = mark(
      `<div class="elementToProof">Confirmed for Monday.</div><div id="appendonsend"></div><hr style="display:inline-block;width:98%" tabindex="-1"><div id="divRplyFwdMsg" dir="ltr"><font face="Calibri, sans-serif" style="font-size:11pt" color="#000000"><b>From:</b> ${SAM}<br><b>Sent:</b> Tuesday, December 15, 2026 9:12 AM<br><b>To:</b> Ada Lane &lt;ada@example.org&gt;<br><b>Subject:</b> Monday slot</font><div>&nbsp;</div></div><div><p>Is Monday still free?</p></div>`,
    );
    expect(shown).toBe("Confirmed for Monday.");
    expect(body.querySelector("hr")?.hasAttribute(QUOTE_ATTRIBUTE)).toBe(true);
  });

  it.each([
    ["Yahoo", `<div class="ydp1a2b3c4dyahoo-style-wrap"><div>See you there.</div></div><div id="ydp9f8e7yahoo_quoted_1234" class="ydp9f8e7yahoo_quoted"><div>On Tuesday, December 15, 2026 at 09:12:00 AM GMT+1, ${SAM} wrote:</div><div><br></div><div><div>The party starts at eight.</div></div></div>`],
    ["Proton", `<div>See you there.</div><div class="protonmail_quote">------- Original Message -------<br>On Tuesday, December 15th, 2026 at 09:12, ${SAM} wrote:<br><blockquote class="protonmail_quote" type="cite">The party starts at eight.</blockquote><br></div>`],
    ["Tuta", `<div>See you there.</div><br><div class="tutanota_quote"><div>15 Dec 2026, 09:12 by sam@example.com:</div><blockquote class="tutanota_quote">The party starts at eight.</blockquote></div>`],
    ["Zoho", `<div>See you there.</div><div class="zmail_extra_hr" style="border-top:1px solid rgb(204,204,204);height:0px"><br></div><div class="zmail_extra"><div><br></div><div>---- On Tue, 15 Dec 2026 09:12:00 +0100 <b>${SAM}</b> wrote ---<br></div><blockquote>The party starts at eight.</blockquote></div>`],
    ["Solace", `<p>See you there.</p><p>On Dec 15, Sam Rivera wrote:</p><div data-quoted-html><p>The party starts at eight.</p></div>`],
    ["a plain client", `<p>See you there.</p><p>On Tue, Dec 15, 2026 at 9:12 AM ${SAM} wrote:</p><blockquote><p>The party starts at eight.</p></blockquote>`],
  ])("hides a %s quote", (_client, html) => {
    const { marked, shown, hidden } = mark(html);
    expect(marked).toBe(true);
    expect(shown).toBe("See you there.");
    expect(hidden).toContain("The party starts at eight.");
  });
});

describe("markQuotedHistory attributions", () => {
  it.each([
    ["English", `On Tue, 15 Dec 2026 at 09:12, ${SAM} wrote:`],
    ["German Gmail", `Am Di., 15. Dez. 2026 um 09:12 Uhr schrieb ${SAM}:`],
    ["German Thunderbird", "Am 15.12.2026 um 09:12 schrieb Sam Rivera:"],
    ["French", `Le mar. 15 déc. 2026 à 09:12, ${SAM} a écrit :`],
    ["Spanish", "El mar, 15 dic 2026 a las 09:12, Sam Rivera (&lt;sam@example.com&gt;) escribió:"],
    ["Italian", `Il giorno mar 15 dic 2026 alle ore 09:12 ${SAM} ha scritto:`],
    ["Dutch", `Op di 15 dec 2026 om 09:12 schreef ${SAM}:`],
    ["Portuguese", `Em ter., 15 de dez. de 2026 às 09:12, ${SAM} escreveu:`],
    ["Swedish", `Den tis 15 dec. 2026 kl 09:12 skrev ${SAM}:`],
    ["Danish", `Den tir. 15. dec. 2026 kl. 09.12 skrev ${SAM}:`],
    ["Norwegian", `tir. 15. des. 2026 kl. 09:12 skrev ${SAM}:`],
    ["Polish", `W dniu wt., 15.12.2026 o 09:12 ${SAM} napisał(a):`],
    ["Russian Gmail", `вт, 15 дек. 2026 г. в 09:12, ${SAM}:`],
    ["Russian Thunderbird", "15.12.2026 09:12, Sam Rivera пишет:"],
    ["Japanese Gmail", `2026年12月15日(火) 9:12 ${SAM}:`],
    ["Japanese Thunderbird", "2026/12/15 9:12、Sam Rivera さんは書きました:"],
    ["Chinese", `${SAM} 于2026年12月15日周二 09:12写道：`],
    ["Korean", `2026년 12월 15일 (화) 오전 9:12, ${SAM}님이 작성:`],
    ["Finnish", `ti 15. jouluk. 2026 klo 9.12 ${SAM} kirjoitti:`],
    ["Turkish", `${SAM}, 15 Ara 2026 Sal, 09:12 tarihinde şunu yazdı:`],
  ])("hides a %s attribution with the blockquote below it", (_language, attribution) => {
    const { shown, hidden } = mark(`<p>Reply text.</p><p>${attribution}</p><blockquote><p>Quoted text.</p></blockquote>`);
    expect(shown).toBe("Reply text.");
    expect(hidden).toMatch(/Quoted text\.$/);
  });

  it("hides an attribution that a plain-text client wrapped over two lines", () => {
    const { shown, hidden } = mark(
      `<pre>Sounds right to me.\n\nOn Tue, 15 Dec 2026 at 09:12, ${SAM}\nwrote:\n&gt; The numbers look off.\n&gt; Can you check?\n</pre>`,
    );
    expect(shown).toBe("Sounds right to me.");
    expect(hidden).toBe("On Tue, 15 Dec 2026 at 09:12, Sam Rivera <sam@example.com> wrote: > The numbers look off. > Can you check?");
  });
});

describe("markQuotedHistory text quoting", () => {
  it("hides a trailing run of > lines with its attribution", () => {
    const { shown, hidden } = mark(`<div>Sounds right to me.<br><br>On Tue, 15 Dec 2026 at 09:12, ${SAM} wrote:<br>&gt; The numbers look off.<br>&gt;<br>&gt; Can you check?<br></div>`);
    expect(shown).toBe("Sounds right to me.");
    expect(hidden).toMatch(/^On Tue.*Can you check\?$/);
  });

  it.each([
    ["an Outlook separator", "-----Original Message-----<br>From: Sam Rivera<br>Sent: Tuesday, 15 December 2026 09:12<br>To: Ada Lane<br>Subject: Plan"],
    ["a Gmail forward", "---------- Forwarded message ---------<br>From: Sam Rivera<br>Date: Tue, 15 Dec 2026 at 09:12<br>Subject: Plan"],
    ["a Thunderbird forward", "-------- Forwarded Message --------"],
    ["an Apple forward", "Begin forwarded message:<br><br>From: Sam Rivera<br>Subject: Plan<br>Date: 15 December 2026 at 09:12:00 CET"],
    ["an underscored header", "________________________________<br>From: Sam Rivera<br>Sent: Tuesday, 15 December 2026 09:12<br>Subject: Plan"],
    ["a German separator", "-----Ursprüngliche Nachricht-----"],
    ["a French forward", "-------- Message transféré --------"],
    ["a Spanish forward", "---------- Mensaje reenviado ---------"],
    ["an Italian separator", "-----Messaggio originale-----"],
    ["a Dutch forward", "---------- Doorgestuurd bericht ---------"],
    ["a Portuguese forward", "---------- Mensagem encaminhada ---------"],
    ["a Swedish forward", "---------- Vidarebefordrat meddelande ---------"],
    ["a Danish forward", "---------- Videresendt meddelelse ---------"],
    ["a Norwegian separator", "-----Opprinnelig melding-----"],
    ["a Polish forward", "---------- Przekazana wiadomość ---------"],
    ["a Russian forward", "---------- Пересланное сообщение ---------"],
    ["a Japanese forward", "---------- 転送されたメッセージ ---------"],
    ["a Chinese forward", "---------- 转发的邮件 ---------"],
    ["an Apple German forward", "Anfang der weitergeleiteten Nachricht:"],
  ])("hides everything from %s on", (_label, separator) => {
    const { shown, hidden } = mark(`<div>See below.<br><br>${separator}<br><br>Old message text.</div>`);
    expect(shown).toBe("See below.");
    expect(hidden).toMatch(/Old message text\.$/);
  });

  it.each([
    ["German", "Von", "Gesendet", "An", "Betreff"],
    ["French", "De", "Envoyé", "À", "Objet"],
    ["Spanish", "De", "Fecha", "Para", "Asunto"],
    ["Italian", "Da", "Inviato", "A", "Oggetto"],
    ["Dutch", "Van", "Verzonden", "Aan", "Onderwerp"],
    ["Portuguese", "De", "Enviado", "Para", "Assunto"],
    ["Swedish", "Från", "Skickat", "Till", "Ämne"],
    ["Danish", "Fra", "Sendt", "Til", "Emne"],
    ["Norwegian", "Fra", "Dato", "Til", "Emne"],
    ["Polish", "Od", "Wysłano", "Do", "Temat"],
    ["Russian", "От", "Отправлено", "Кому", "Тема"],
    ["Japanese", "差出人", "送信日時", "宛先", "件名"],
    ["Chinese", "发件人", "发送时间", "收件人", "主题"],
  ])("hides a %s header block and the message under it", (_language, from, sent, to, subject) => {
    const { shown, hidden } = mark(
      `<div>Reply text.</div><div><b>${from}:</b> ${SAM}<br><b>${sent}:</b> 15.12.2026 09:12<br><b>${to}:</b> Ada Lane<br><b>${subject}:</b> Plan</div><div>Quoted text.</div>`,
    );
    expect(shown).toBe("Reply text.");
    expect(hidden).toMatch(/Quoted text\.$/);
  });

  it("hides everything after a separator inside its container but not after it", () => {
    const { shown } = mark(
      `<div><div>Note for the team.</div><div>---------- Forwarded message ---------<br>From: Sam Rivera<br>Date: Tue, 15 Dec 2026<br>Subject: Plan</div><div>Forwarded body.</div></div><div>Sent from the office printer queue.</div>`,
    );
    expect(shown).toBe("Note for the team. Sent from the office printer queue.");
  });
});

describe("markQuotedHistory leaves ordinary mail alone", () => {
  it.each([
    ["an inline reply", "<div>&gt; Can you bring the projector?<br>Yes, I will.<br>&gt; And the cables?<br>Those too.<br></div>"],
    ["an inline reply ending in a quote", "<div>&gt; Can you bring the projector?<br>Yes.<br>&gt; Thanks in advance,<br>&gt; Sam<br></div>"],
    [
      "a Gmail inline reply",
      `<div dir="ltr">Answers below.</div><div class="gmail_quote"><div class="gmail_attr">On Tue, 15 Dec 2026 at 09:12, ${SAM} wrote:<br></div><blockquote class="gmail_quote">Can you bring the projector?</blockquote><div>Yes, I will.</div><blockquote class="gmail_quote">And the cables?</blockquote><div>Those too.</div></div>`,
    ],
    ["a newsletter quote", "<h1>Weekly notes</h1><p>Our favourite line this week:</p><blockquote>Simplicity is a prerequisite for reliability.</blockquote><p>See you next week.</p>"],
    ["a quote attributed without a date", "<p>Last week, Ada wrote:</p><blockquote>Ship small changes.</blockquote><p>We agree.</p>"],
    ["a signature", "<p>Thanks</p><p>-- <br>Sam Rivera<br>Example Ltd</p>"],
    ["travel details", "<p>Your trip</p><p>From: Amsterdam<br>To: Lisbon<br>Date: 15 Dec 2026</p><p>Have a good flight</p>"],
    ["a single quoted-looking line", "<p>Remember:</p><p>&gt; 50 entries are needed to qualify</p>"],
    ["a quote and nothing else", '<blockquote type="cite">Old text</blockquote>'],
    ["a forward without a note", "<div>---------- Forwarded message ---------<br>From: Sam Rivera<br>Date: Tue, 15 Dec 2026<br>Subject: Plan<br><br>Body</div>"],
    ["a quote under only a tracking pixel", '<img src="https://track.example/p.gif" width="1" height="1"><blockquote type="cite">Old text</blockquote>'],
  ])("does not hide %s", (_label, html) => {
    const before = parseBody(sanitizeUntrustedEmailHtml(html, { profile: "reader" })).innerHTML;
    const { marked, body } = mark(html);
    expect(marked).toBe(false);
    expect(body.innerHTML).toBe(before);
  });

  it("counts a real image as something left to read", () => {
    expect(mark('<img src="cid:photo@example.com" width="400" height="300" alt="Photo"><blockquote type="cite">Old text</blockquote>').marked).toBe(true);
  });

  it("marks the same nodes when run again", () => {
    const { body } = mark(`<div>Sounds right to me.<br><br>On Tue, 15 Dec 2026 at 09:12, ${SAM} wrote:<br>&gt; One<br>&gt; Two</div><div class="gmail_quote"><div class="gmail_attr">On Mon, Ada wrote:</div><blockquote class="gmail_quote">Old</blockquote></div>`);
    const once = body.innerHTML;
    expect(markQuotedHistory(body)).toBe(true);
    expect(body.innerHTML).toBe(once);
  });

  it("keeps its marks through the reader's final sanitize", () => {
    const { html, analysis } = prepareMailReader({
      html: `<p>Reply</p><div class="gmail_quote"><div class="gmail_attr">On Tue, 15 Dec 2026 at 09:12, ${SAM} wrote:</div><blockquote class="gmail_quote">Old</blockquote></div>`,
      appIsDark: false,
      emailAppearance: "auto",
      flipped: false,
      blockRemoteImages: false,
      blockTrackingPixels: false,
      darkCanvas: "#1a1a1a",
    });
    expect(analysis.hasQuote).toBe(true);
    expect(parseBody(html).querySelector(`blockquote${MARKED}`)?.textContent).toBe("Old");
  });
});

describe("markQuotedHistory on hostile input", () => {
  const BUDGET_MS = 5000;

  it.each([
    ["50,000 quoted lines", `<div>Reply<br><br>On Tue, 15 Dec 2026, ${SAM} wrote:<br>${"&gt; quoted line<br>".repeat(50_000)}</div>`, true],
    ["50,000 preformatted quoted lines", `<pre>Reply\n\nOn Tue, 15 Dec 2026, ${SAM} wrote:\n${"&gt; quoted line\n".repeat(50_000)}</pre>`, true],
    ["5,000 rules above a header", `<p>Reply</p>${"<hr>".repeat(5000)}<div>From: Sam<br>Sent: today<br>Subject: Plan</div><p>Old</p>`, true],
    ["5,000 attribution lines", "<p>On Mon, Ada wrote:</p>".repeat(5000), false],
    ["3,000 attributed blockquotes", "<p>On Mon, Ada wrote:</p><blockquote>Old</blockquote>".repeat(3000), false],
    ["5,000 partial header blocks", "<div>From: Sam<br>Date: today<br></div>".repeat(5000), false],
    ["5,000 separators", "<p>Reply</p>" + "<div>-----Original Message-----</div>".repeat(5000), true],
    ["address-like attributions", `<p>Reply</p>${`<p>${"@".repeat(290)}&gt;:</p><blockquote>Old</blockquote><p>New</p>`.repeat(2000)}`, false],
    ["400 nested cited blockquotes", `<p>Reply</p>${'<blockquote type="cite">On Mon, 14 Dec 2026, Ada wrote:'.repeat(400)}`, true],
    ["400 nested plain blockquotes", `<p>Reply</p>${"<blockquote>On Mon, Ada wrote:".repeat(400)}`, true],
  ])("stays linear on %s", (_label, html, expected) => {
    const body = parseBody(html);
    let marked = false;
    const elapsed = timed(() => {
      marked = markQuotedHistory(body);
    });
    expect(elapsed).toBeLessThan(BUDGET_MS);
    expect(marked).toBe(expected);
  });
});
