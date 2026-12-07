import { describe, expect, it } from "@jest/globals";

import {
  splitPlaintextQuote,
  splitHtmlQuote,
} from "../mail-quoted-text";

describe("splitPlaintextQuote", () => {
  it("returns the full text as body when there is no quote", () => {
    const text = "Hello world\nHow are you?";
    const result = splitPlaintextQuote(text);
    expect(result.body).toBe(text);
    expect(result.quote).toBeNull();
  });

  it("splits app-generated separator: \\n\\n---\\nOn <date>, <email> wrote:", () => {
    const body = "synthetic reply";
    const quote =
      "On 01/06/2026, 10:00:00, sender@example.com wrote:\nsynthetic quoted line";
    const text = `${body}\n\n---\n${quote}`;
    const result = splitPlaintextQuote(text);
    expect(result.body).toBe(body);
    expect(result.quote).toContain("wrote:");
  });

  it("splits Gmail ISO-date style: On DD/MM/YYYY, HH:MM:SS, email wrote:", () => {
    const body = "Synthetic opening line";
    const text =
      `${body}\n\nOn 01/06/2026, 09:00:00, sender@example.com wrote:\nsynthetic attachment note`;
    const result = splitPlaintextQuote(text);
    expect(result.body).toBe(body);
    expect(result.quote).not.toBeNull();
  });

  it("splits Gmail weekday format: On Mon, 1 Jan 2026 at 12:00, Name <email> wrote:", () => {
    const body = "Thanks for the reply!";
    const text =
      `${body}\n\nOn Mon, 1 Jun 2026 at 10:30, <owner@solace.test> wrote:\nsynthetic reply`;
    const result = splitPlaintextQuote(text);
    expect(result.body).toBe(body);
    expect(result.quote).not.toBeNull();
  });

  it("splits classic Outlook separator ---- Original Message ----", () => {
    const body = "Please see below";
    const text = `${body}\n---- Original Message ----\nFrom: test@example.com`;
    const result = splitPlaintextQuote(text);
    expect(result.body).toBe(body);
    expect(result.quote).not.toBeNull();
  });

  it("splits Outlook From/Sent/To header block", () => {
    const body = "See attached";
    const text =
      `${body}\nFrom: sender@example.com\nSent: Mon, 19 May 2026 12:00\nTo: recipient@example.com\nSubject: Hello`;
    const result = splitPlaintextQuote(text);
    expect(result.body).toBe(body);
    expect(result.quote).not.toBeNull();
  });

  it("does not split when the quote delimiter appears at the very start", () => {
    // If there's no real body, return the full text unsplit
    const text = "\n\n---\nOn 19/05/2026, sender@example.com wrote:\nhello";
    const result = splitPlaintextQuote(text);
    // Body would be empty, so no split
    expect(result.quote).toBeNull();
  });

  it("handles CRLF line endings from JMAP server (app-generated separator)", () => {
    // JMAP spec §4.1.4 requires CRLF in bodyValues; patterns must still match
    const body = "hi";
    const quote = "On 20/05/2026, 12:00:00, sender@example.com wrote:\noriginal";
    const text = `${body}\r\n\r\n---\r\n${quote}`;
    const result = splitPlaintextQuote(text);
    expect(result.body).toBe(body);
    expect(result.quote).not.toBeNull();
  });

  it("normalises CRLF in the returned body", () => {
    const text = "Hello\r\nWorld\r\n\r\n---\r\nOn 20/05/2026, sender@example.com wrote:\nquote";
    const result = splitPlaintextQuote(text);
    // Body must use \n (normalised), not \r\n
    expect(result.body).not.toContain("\r");
    expect(result.body).toBe("Hello\nWorld");
  });

  it("handles single newline before --- separator (Pattern 4 fallback)", () => {
    // When only one blank line before ---, Pattern 4 catches it
    const body = "hi";
    const text = `${body}\n---\nOn 01/06/2026, 11:00:00, sender@example.com wrote:\nsynthetic answer`;
    const result = splitPlaintextQuote(text);
    expect(result.body).toBe(body);
    expect(result.quote).not.toBeNull();
  });

  it("handles sent message with nested Gmail quoted chain", () => {
    // Full realistic sent message body including forwarded Gmail quote chain
    const text = [
      "hi",
      "",
      "---",
      "On 01/06/2026, 11:00:00, sender@example.com wrote:",
      "synthetic answer",
      "",
      "On Mon, 1 Jun 2026 at 10:30, <owner@solace.test> wrote:",
      "> synthetic reply",
      ">",
      ">",
      "> ---",
      "> On 01/06/2026, 10:00:00, sender@example.com wrote:",
      "> synthetic quoted line",
    ].join("\n");
    const result = splitPlaintextQuote(text);
    // Only the top-level user text should be body
    expect(result.body).toBe("hi");
    expect(result.quote).not.toBeNull();
  });


  it("returns empty body unchanged", () => {
    const result = splitPlaintextQuote("");
    expect(result.body).toBe("");
    expect(result.quote).toBeNull();
  });

  it("handles nested quoted chain correctly (real Gmail example)", () => {
    const text = [
      "synthetic reply",
      "",
      "",
      "---",
      "On 01/06/2026, 10:00:00, sender@example.com wrote:",
      "synthetic quoted line",
      "",
      "On Mon, 1 Jun 2026 at 08:30, <owner@solace.test> wrote:",
      "> synthetic greeting",
    ].join("\n");

    const result = splitPlaintextQuote(text);
    expect(result.body.trim()).toBe("synthetic reply");
    expect(result.quote).not.toBeNull();
  });
});

describe("splitHtmlQuote", () => {
  it("returns html unchanged when no quote markers present", () => {
    const html = "<p>Hello world</p>";
    const result = splitHtmlQuote(html);
    expect(result.html).toBe(html);
    expect(result.hasQuote).toBe(false);
  });

  it("detects gmail_quote class", () => {
    const html = `<p>New message</p><div class="gmail_quote"><p>Old quoted message</p></div>`;
    const result = splitHtmlQuote(html);
    expect(result.hasQuote).toBe(true);
    // The stripped version should not contain the gmail_quote div
    expect(result.html).not.toContain("gmail_quote");
  });

  it("detects blockquote[type=cite]", () => {
    const html = `<p>Reply text</p><blockquote type="cite"><p>Original</p></blockquote>`;
    const result = splitHtmlQuote(html);
    expect(result.hasQuote).toBe(true);
    expect(result.html).not.toContain('blockquote type="cite"');
  });

  it("does not strip when stripped body would be empty", () => {
    // Edge case: if ALL content is in a gmail_quote, return unsplit
    const html = `<div class="gmail_quote"><p>Everything</p></div>`;
    const result = splitHtmlQuote(html);
    // hasQuote should be false because stripping leaves empty body
    expect(result.hasQuote).toBe(false);
    expect(result.html).toBe(html);
  });

  it("detects gmail_extra class", () => {
    const html = `<p>Hi!</p><div class="gmail_extra">On date, person wrote:<br /><blockquote>...</blockquote></div>`;
    const result = splitHtmlQuote(html);
    expect(result.hasQuote).toBe(true);
    expect(result.html).not.toContain("gmail_extra");
  });

  it("detects Solace reply quotes with hr and blockquote", () => {
    const html =
      '<p>Reply with <strong>formatting</strong></p><ul><li>one</li></ul><p></p><hr><p>On 6/23/2026, alice@example.com wrote:</p><blockquote><p>Original</p></blockquote>';
    const result = splitHtmlQuote(html);
    expect(result.hasQuote).toBe(true);
    expect(result.html).toContain("<strong>formatting</strong>");
    expect(result.html).toContain("<ul>");
    expect(result.html).not.toContain("<hr>");
    expect(result.html).not.toContain("alice@example.com wrote");
  });

  it("detects Solace forward quotes", () => {
    const html =
      '<p>See below</p><hr><p>Forwarded message from bob@example.com:</p><p>Original body</p>';
    const result = splitHtmlQuote(html);
    expect(result.hasQuote).toBe(true);
    expect(result.html).toBe("<p>See below</p>");
  });

  it("preserves rich text lists in non-reply html", () => {
    const html = "<p>Hello</p><ul><li>alpha</li><li>beta</li></ul>";
    const result = splitHtmlQuote(html);
    expect(result.hasQuote).toBe(false);
    expect(result.html).toBe(html);
  });

  it("takes the attribution line with its quote", () => {
    const thunderbird =
      '<html><body><p>Fine by me.</p><div class="moz-cite-prefix">On 1/12/2026 10:00, Mara wrote:<br></div><blockquote type="cite" cite="mid:x"><p>Old</p></blockquote></body></html>';
    expect(splitHtmlQuote(thunderbird)).toEqual({ html: "<html><body><p>Fine by me.</p></body></html>", hasQuote: true });
  });

  it("keeps a reply that ends in the attribution line", () => {
    const { html, hasQuote } = splitHtmlQuote(
      "<div>Thanks, see you there.<br>On Mon, Mara wrote:</div><blockquote>Old</blockquote>",
    );
    expect(hasQuote).toBe(true);
    expect(html).toContain("Thanks, see you there.");
    expect(html).not.toContain("Old");
  });

  it("splits the quoted mail both composers write", () => {
    const sent = '<p>Yes</p><div><p>On 1 Dec 2026, Mara &lt;mara@example.com&gt; wrote:</p></div><div data-quoted-html><p>Old</p></div>';
    expect(splitHtmlQuote(sent)).toEqual({ html: "<p>Yes</p>", hasQuote: true });
  });

  it("splits Outlook's ruled reply header and everything under it", () => {
    const outlook =
      '<div>Agreed.</div><div><hr tabindex="-1"><div id="divRplyFwdMsg"><b>Van:</b> Mara</div><div>Old</div>loose old</div><p>Kept</p>';
    expect(splitHtmlQuote(outlook)).toEqual({ html: "<div>Agreed.</div><div></div><p>Kept</p>", hasQuote: true });
  });

  it("leaves the ruled lines of a newsletter alone", () => {
    const newsletter = "<h1>News</h1><hr><p>From the editors: a busy month.</p><hr><p>On Monday we ship.</p>";
    expect(splitHtmlQuote(newsletter)).toEqual({ html: newsletter, hasQuote: false });
  });

  it("leaves a blockquote nobody is credited with alone", () => {
    const comment = "<p>I like this line</p><blockquote>One surface.</blockquote>";
    expect(splitHtmlQuote(comment)).toEqual({ html: comment, hasQuote: false });
  });

  it("reads markup a browser would: open paragraphs, quoted angle brackets, styles and comments", () => {
    const html =
      '<style>.gmail_quote{color:red}</style><!-- <div class="gmail_quote"> --><p title="a > b">Hi<p>On Mon, Mara wrote:<blockquote>Old</blockquote><p>Bye';
    expect(splitHtmlQuote(html)).toEqual({
      html: '<style>.gmail_quote{color:red}</style><!-- <div class="gmail_quote"> --><p title="a > b">Hi<p>Bye',
      hasQuote: true,
    });
  });

  it.each([
    ["open comments", "<!--".repeat(200_000)],
    ["open tags", "<div a=\"".repeat(100_000)],
    ["unmatched closing tags in deep markup", "<div>".repeat(50_000) + "</p>".repeat(50_000)],
    ["line breaks before quotes", "<br>".repeat(100_000) + "<blockquote>x</blockquote>".repeat(10_000)],
    ["nested quotes", '<div>On x wrote:</div><blockquote>'.repeat(20_000)],
  ])("stays linear on %s", (_name, hostile) => {
    const started = performance.now();
    splitHtmlQuote(`<p>Hi</p><hr>${hostile}`);
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});
