import { describe, expect, it } from "@jest/globals";
import { extractMailCalendarInvite } from "../mail-calendar-invite";
import { MAX_MAIL_DISPLAY_HTML_CHARACTERS } from "../mail-mime-limits";
import { parseMailMimeContent } from "../mail-mime-parser";

const PNG = "iVBORw0KGgo=";
const B64 = "Content-Transfer-Encoding: base64";
const part = (headers: string[], body: string) => [...headers, "", body].join("\r\n");
const html = (body: string) => part(["Content-Type: text/html; charset=utf-8"], body);
const plain = (body: string) => part(["Content-Type: text/plain; charset=utf-8"], body);
const multipart = (type: string, ...parts: string[]) =>
  [`Content-Type: multipart/${type}; boundary="${type}"`, "", ...parts.flatMap((entry) => [`--${type}`, entry]), `--${type}--`, ""].join("\r\n");
const picture = (cid: string, extra: string[] = [], body = PNG) =>
  part([`Content-Type: image/png; name="${cid}.png"`, "Content-Disposition: inline", `Content-ID: <${cid}>`, B64, ...extra], body);
const names = (raw: string) =>
  parseMailMimeContent(raw).attachments.flatMap((entry) => (entry.unlisted ? [] : [entry.filename]));
const ics = (uid: string, method = "REQUEST") =>
  ["BEGIN:VCALENDAR", `METHOD:${method}`, "BEGIN:VEVENT", `UID:${uid}`, "SUMMARY:Trail walk", "DTSTART:20270108T090000Z", "END:VEVENT", "END:VCALENDAR"].join("\r\n");

describe("files without an attachment disposition", () => {
  it("lists an inline photo between two texts, as Apple Mail sends it", () => {
    const parsed = parseMailMimeContent(
      multipart(
        "mixed",
        plain("Before"),
        part(["Content-Type: image/jpeg; name=IMG_0001.jpeg", "Content-Disposition: inline; filename=IMG_0001.jpeg", B64], "/9j/4AAQ"),
        plain("After"),
      ),
    );
    expect(parsed.text).toBe("Before\n\nAfter");
    expect(parsed.attachments).toMatchObject([{ filename: "IMG_0001.jpeg", mimeType: "image/jpeg" }]);
    expect(parsed.attachments[0]?.content).toEqual(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]));
  });

  it("lists parts with only a name, only a type or an unknown disposition", () => {
    expect(
      names(
        multipart(
          "mixed",
          plain("See attached"),
          part(["Content-Type: application/pdf; name=plan.pdf", B64], "JVBERg=="),
          part(["Content-Type: image/png", B64], PNG),
          part(["Content-Type: application/pdf", "Content-Disposition: x-other", B64], "JVBERg=="),
          part(["Content-Type: application/zip", B64], "UEsDBA=="),
        ),
      ),
    ).toEqual(["plan.pdf", "image.png", "document.pdf", null]);
  });

  it("lists every photo of a mail that has no text", () => {
    expect(names(multipart("mixed", picture("a"), picture("b")))).toEqual(["a.png", "b.png"]);
  });

  it("lists a calendar file by name but not the calendar or AMP copy of a body", () => {
    expect(
      names(
        multipart(
          "mixed",
          multipart(
            "alternative",
            plain("Invitation"),
            part(["Content-Type: text/x-amp-html"], "<html amp4email></html>"),
            html("<p>Invitation</p>"),
            part(["Content-Type: text/calendar; method=REQUEST"], "BEGIN:VCALENDAR\r\nEND:VCALENDAR"),
          ),
          part(["Content-Type: text/calendar; name=invite.ics"], "BEGIN:VCALENDAR\r\nEND:VCALENDAR"),
        ),
      ),
    ).toEqual(["invite.ics"]);
  });

  it.each([
    ["alone", [], []],
    ["beside the same invitation as a file", [part(["Content-Type: application/ics; name=invite.ics", "Content-Disposition: attachment; filename=invite.ics"], ics("walk@example.com"))], ["invite.ics"]],
    ["beside an unreadable calendar", [part(["Content-Type: text/calendar"], "BEGIN:VCALENDAR\r\nEND:VCALENDAR")], []],
  ])("reads an invitation from a nameless calendar part, %s", (_name, others, listed) => {
    const calendar = part(["Content-Type: text/calendar; method=REQUEST; charset=utf-8", B64], btoa(ics("walk@example.com")));
    const { attachments } = parseMailMimeContent(multipart("mixed", ...others, multipart("alternative", plain("Trail walk"), calendar)));
    const files = attachments.map(({ filename, mimeType, content }) => ({ name: filename, type: mimeType, content }));
    expect(extractMailCalendarInvite({ attachments: files })).toMatchObject({ uid: "walk@example.com", method: "REQUEST", title: "Trail walk" });
    expect(attachments.filter((entry) => !entry.unlisted).map((entry) => entry.filename)).toEqual(listed);
    expect(attachments.filter((entry) => entry.unlisted).map((entry) => entry.filename)).toContain("invite.ics");
  });

  it("does not list PGP and S/MIME control parts, keys or protected headers", () => {
    const control = [
      "application/pgp-encrypted",
      "application/pgp-signature; name=signature.asc",
      "application/pgp-keys; name=key.asc",
      "application/pkcs7-signature; name=smime.p7s",
      "application/x-pkcs7-signature; name=smime.p7s",
      'text/rfc822-headers; protected-headers="v1"',
      'multipart/mixed; boundary="empty"',
    ].map((type) => part([`Content-Type: ${type}`], ""));
    expect(names(multipart("mixed", plain("Signed"), ...control))).toEqual([]);
  });

  it("removes characters that disguise a file's type from its name", () => {
    expect(
      names(
        multipart(
          "mixed",
          plain("x"),
          part(
            ["Content-Type: application/octet-stream", "Content-Disposition: attachment; filename*=UTF-8''report%E2%80%AEfdp.exe", B64],
            "AAAA",
          ),
        ),
      ),
    ).toEqual(["reportfdp.exe"]);
  });
});

describe("pictures the HTML names by content id", () => {
  const related = (body: string, ...parts: string[]) => multipart("related", html(body), ...parts);

  it.each([
    ["double quotes", '<img src="cid:x@y">', "x@y"],
    ["single quotes", "<img alt='a > b' src='cid:x@y'>", "x@y"],
    ["no quotes", "<img src=cid:x@y>", "x@y"],
    ["an encoded reference", '<IMG SRC="CID:x%40y">', "x@y"],
    ["an entity in the reference", '<img src="cid:x&#64;y">', "x@y"],
  ])("shows the picture in place with %s", (_name, body, cid) => {
    const parsed = parseMailMimeContent(related(body, picture(cid)));
    expect(parsed.html).toContain(`src="data:image/png;base64,${PNG}"`);
    expect(parsed.html).not.toMatch(/cid:/i);
    expect(parsed.attachments).toMatchObject([{ filename: `${cid}.png`, shownInline: true }]);
    expect(parsed.truncated).toBe(false);
  });

  it("shows a referenced picture that is marked as an attachment, wherever it sits in the message", () => {
    const parsed = parseMailMimeContent(
      multipart(
        "mixed",
        html('<img src="cid:a"><img src="cid:a">'),
        part(["Content-Type: application/octet-stream; name=a.png", "Content-Disposition: attachment", "Content-ID: <a>", B64], PNG),
      ),
    );
    expect(parsed.html?.match(/data:image\/png/g)).toHaveLength(2);
    expect(parsed.attachments).toMatchObject([{ filename: "a.png", shownInline: true }]);
  });

  it("lists a picture the HTML does not name, names outside an image source, or that no HTML can show", () => {
    for (const raw of [
      related("<p>No picture</p>", picture("a")),
      related('<td background="cid:a">', picture("a")),
      related('<!-- <img src="cid:a"> -->', picture("a")),
      related('<style>/*<img src="cid:a">*/</style>', picture("a")),
      related('<a title="src=cid:a">x</a>', picture("a")),
      related('<img data-src="cid:a" alt="src=cid:a">', picture("a")),
      multipart("related", plain('<img src="cid:a">'), picture("a")),
    ]) {
      const parsed = parseMailMimeContent(raw);
      expect(parsed.html ?? "").not.toContain("data:");
      expect(parsed.attachments).toHaveLength(1);
      expect(parsed.attachments[0]?.shownInline).toBeUndefined();
    }
  });

  it("never places SVG, HTML or a mislabelled file in the page", () => {
    const active = btoa('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
    for (const type of ["image/svg+xml", "text/html; name=a.html", "image/png"]) {
      const parsed = parseMailMimeContent(
        related('<img src="cid:a">', part([`Content-Type: ${type}`, "Content-Disposition: attachment", "Content-ID: <a>", B64], active)),
      );
      expect(parsed.html).toBe('<img src="cid:a">');
      expect(parsed.attachments).toHaveLength(1);
      expect(parsed.attachments[0]?.shownInline).toBeUndefined();
    }
  });

  it("types a picture by its bytes, whatever the sender declared", () => {
    const gif = btoa("GIF89a......");
    const parsed = parseMailMimeContent(related('<img src="cid:a">', picture("a", [], gif)));
    expect(parsed.html).toBe(`<img src="data:image/gif;base64,${gif}">`);
  });

  it("places the first of two pictures that share a content id and lists the other", () => {
    const parsed = parseMailMimeContent(related('<img src="cid:a">', picture("a"), picture("a")));
    expect(parsed.attachments.map((entry) => entry.shownInline)).toEqual([true, undefined]);
  });

  it("stays within the HTML limit, counts every use, and lists what does not fit without calling the mail truncated", () => {
    const large = btoa("\x89PNG\r\n\x1a\n" + "x".repeat(3000));
    const limits = { text: 1000, html: 6000 };
    const once = parseMailMimeContent(related('<img src="cid:a"><img src="cid:b">', picture("a", [], large), picture("b", [], large)), limits);
    expect(once.html?.length).toBeLessThanOrEqual(limits.html);
    expect(once.attachments.map((entry) => entry.shownInline)).toEqual([true, undefined]);
    expect(once.truncated).toBe(false);
    const repeated = parseMailMimeContent(related('<img src="cid:a">'.repeat(100), picture("a", [], large)), limits);
    expect(repeated.html).not.toContain("data:");
    expect(repeated.attachments.map((entry) => entry.shownInline)).toEqual([undefined]);
  });

  it("lists the pictures when the HTML itself is too large to show", () => {
    const parsed = parseMailMimeContent(related(`<img src="cid:a">${"x".repeat(200)}`, picture("a")), { text: 100, html: 100 });
    expect(parsed).toMatchObject({ html: null, truncated: true });
    expect(parsed.attachments[0]?.shownInline).toBeUndefined();
  });

  it.each([
    ["images without an end", "<img ".repeat(400_000)],
    ["unclosed quotes", '<img a="'.repeat(300_000)],
    ["empty attributes", `<img ${'a="" '.repeat(500_000)}`],
    ["a long attribute name", `<img ${"a".repeat(3_000_000)}`],
    ["blank runs", `<img a${" ".repeat(3_000_000)}b`],
    ["unclosed comments", "<!-- ".repeat(400_000)],
  ])("reads hostile %s in linear time", (_name, body) => {
    const raw = related(`${body}<img src="cid:a">`, picture("a"));
    expect(raw.length).toBeLessThan(MAX_MAIL_DISPLAY_HTML_CHARACTERS);
    const started = Date.now();
    expect(parseMailMimeContent(raw).attachments).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
