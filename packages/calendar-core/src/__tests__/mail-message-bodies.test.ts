import { describe, expect, it } from "@jest/globals";
import { classifyMessageEncryption, extractMessageBodies, hasDecryptedFile, hasMailMimeSignature, mailOriginalBlobId, MAX_MAIL_ORIGINAL_BYTES, messageHasVisibleAttachments, resolveMailAttachmentEncryption, withListedMailFiles } from "../mail-message-bodies";

const ENCRYPTED = 'multipart/encrypted; protocol="application/pgp-encrypted"; boundary="x"';

describe("messageHasVisibleAttachments", () => {
  it("does not count an encrypted row's envelope, which the server reports as attachments", () => {
    expect(messageHasVisibleAttachments({ hasAttachment: true, "header:Content-Type:asText": ENCRYPTED })).toBe(false);
    expect(
      messageHasVisibleAttachments({
        attachments: [{ type: "application/pgp-encrypted" }, { type: "application/octet-stream", name: "message" }],
        bodyStructure: { type: "multipart/encrypted" },
      }),
    ).toBe(false);
  });

  it("counts the files of decrypted mail but not a logo its HTML shows, an invitation part or a key", () => {
    const encrypted = { hasAttachment: true, "header:Content-Type:asText": ENCRYPTED };
    const shown = (files: Parameters<typeof hasDecryptedFile>[0]) => messageHasVisibleAttachments(encrypted, hasDecryptedFile(files));
    expect(shown([{ name: "trail.jpeg", type: "image/jpeg" }])).toBe(true);
    expect(shown([{ name: "logo.png", type: "image/png", shownInline: true }, { type: "text/calendar", unlisted: true }, { name: "key.asc" }])).toBe(false);
    expect(shown(null)).toBe(false);
  });

  it("counts a photo placed between texts, which the server lists only among the body parts", () => {
    const body = [{ partId: "1", type: "text/plain" }, { blobId: "photo", type: "image/jpeg" }, { partId: "3", type: "text/plain" }];
    const row = { id: "m", hasAttachment: false, attachments: [], textBody: body, htmlBody: body };
    expect(messageHasVisibleAttachments(withListedMailFiles(row))).toBe(true);
  });

  it("believes the server about readable mail", () => {
    const mixed = { "header:Content-Type:asText": 'multipart/mixed; boundary="x"' };
    expect(messageHasVisibleAttachments({ ...mixed, hasAttachment: true })).toBe(true);
    expect(messageHasVisibleAttachments({ ...mixed, hasAttachment: false })).toBe(false);
    expect(messageHasVisibleAttachments({ hasAttachment: true, "header:Content-Type:asText": null })).toBe(true);
  });

  it("leaves keys and signatures out of a full message's files", () => {
    expect(messageHasVisibleAttachments({ hasAttachment: true, attachments: [{ name: "signature.asc" }] })).toBe(false);
    expect(
      messageHasVisibleAttachments({ attachments: [{ name: "signature.asc" }, { name: "plan.pdf", type: "application/pdf" }] }),
    ).toBe(true);
    expect(messageHasVisibleAttachments({})).toBe(false);
  });
});

it("distinguishes a decoded .asc public key from an encrypted attachment with the same extension", () => {
  const part = (kind: string) => ({
    name: "sender.ASC", type: "application/octet-stream",
    content: new TextEncoder().encode("-----BEGIN PGP " + kind + "-----\n"),
  });
  const key = part("PUBLIC KEY BLOCK");
  const encrypted = part("MESSAGE");
  expect(resolveMailAttachmentEncryption("unknown_encrypted", [key])).toBe("plain");
  expect(resolveMailAttachmentEncryption("unknown_encrypted", [key, encrypted])).toBe("unknown_encrypted");
  expect(resolveMailAttachmentEncryption("unknown_encrypted", [encrypted])).toBe("unknown_encrypted");
  expect(resolveMailAttachmentEncryption("pgp_mime", [key])).toBe("pgp_mime");
});

it("uses the complete original blob for signed MIME and key attachments only within the read budget", () => {
  const message = { id: "m", blobId: "original", size: MAX_MAIL_ORIGINAL_BYTES };
  const signed = {
    ...message,
    bodyStructure: {
      type: "multipart/signed",
      subParts: [{ type: "text/plain", blobId: "body" }, { type: "application/pgp-signature" }],
    },
  };
  expect(hasMailMimeSignature(signed)).toBe(true);
  expect(mailOriginalBlobId(signed)).toBe("original");
  for (const size of [undefined, 0, -1, 0.1, NaN, MAX_MAIL_ORIGINAL_BYTES + 1]) {
    expect(mailOriginalBlobId({ ...signed, size })).toBeNull();
  }
  expect(mailOriginalBlobId(message)).toBeNull();
  const key = { ...message, attachments: [{ name: "publickey - sender - 0123.asc", type: "application/pgp-keys" }] };
  expect(classifyMessageEncryption(key)).toBe("plain");
  expect(mailOriginalBlobId(key)).toBe("original");
  expect(mailOriginalBlobId({ ...key, bodyStructure: { type: "multipart/encrypted" } })).toBeNull();
  expect(mailOriginalBlobId({ ...message, attachments: [{ name: "sender.ASC" }] })).toBe("original");
  const archived = { ...message, attachments: [{ name: "publickey - sender - 0123", type: "application/octet-stream" }] };
  expect(classifyMessageEncryption(archived)).toBe("plain");
  expect(mailOriginalBlobId(archived)).toBe("original");
  expect(mailOriginalBlobId({ ...message, attachments: [{ name: "report.pdf" }] })).toBeNull();
});

// Body lists as Stalwart returns them (RFC 8621 section 4.1.4).
describe("extractMessageBodies with several parts", () => {
  const PLAIN = { type: "text/plain" };
  const HTML = { type: "text/html" };
  const PHOTO = { blobId: "photo", type: "image/jpeg", name: "IMG_1.jpeg", disposition: "inline", size: 9 };

  it("keeps the text after a picture and before a mailing-list footer", () => {
    const list = [{ partId: "1", ...PLAIN }, PHOTO, { partId: "3", ...PLAIN }];
    expect(
      extractMessageBodies({ textBody: list, htmlBody: list, bodyValues: { 1: { value: "Before\n" }, 3: { value: "After" } } }),
    ).toEqual({ text: "Before\n\nAfter", html: null });
  });

  it("escapes a plain footer placed under an HTML body", () => {
    expect(
      extractMessageBodies({
        textBody: [{ partId: "1", ...PLAIN }, { partId: "3", ...PLAIN }],
        htmlBody: [{ partId: "2", ...HTML }, { partId: "3", ...PLAIN }],
        bodyValues: { 1: { value: "Hi" }, 2: { value: "<p>Hi</p>" }, 3: { value: "<img src=x onerror=alert(1)>\nleave & go" } },
      }),
    ).toEqual({
      text: "Hi\n\n<img src=x onerror=alert(1)>\nleave & go",
      html: "<p>Hi</p>\n<div>&lt;img src=x onerror=alert(1)&gt;<br>leave &amp; go</div>",
    });
  });

  it("joins the HTML around an inline picture and reads an HTML part as text beside plain parts", () => {
    expect(
      extractMessageBodies({
        textBody: [{ partId: "1", ...PLAIN }, { partId: "2", ...HTML }],
        htmlBody: [{ partId: "2", ...HTML }, PHOTO, { partId: "4", ...HTML }],
        bodyValues: { 1: { value: "One" }, 2: { value: "<b>Two</b>" }, 4: { value: "<i>Three</i>" } },
      }),
    ).toEqual({ text: "One\n\nTwo", html: "<b>Two</b>\n<i>Three</i>" });
  });

  it("does not show text-only mail as HTML or HTML-only mail as text", () => {
    const text = [{ partId: "1", ...PLAIN }];
    expect(extractMessageBodies({ textBody: text, htmlBody: text, bodyValues: { 1: { value: "a <b>\nb" } } })).toEqual({
      text: "a <b>\nb",
      html: null,
    });
    const html = [{ partId: "1", ...HTML }];
    expect(extractMessageBodies({ textBody: html, htmlBody: html, bodyValues: { 1: { value: "<p>a</p>" } } })).toEqual({
      text: null,
      html: "<p>a</p>",
    });
  });

  it("reports a part the server cut short", () => {
    expect(
      extractMessageBodies({
        textBody: [{ partId: "1", ...PLAIN }, { partId: "2", ...PLAIN }],
        bodyValues: { 1: { value: "a" }, 2: { value: "b", isTruncated: true } },
      }),
    ).toEqual({ text: "a\n\nb", html: null, truncated: true });
  });

  it("decrypts an armored first part alone and leaves armor quoted further down readable", () => {
    const armor = "-----BEGIN PGP MESSAGE-----\n\nabc\n-----END PGP MESSAGE-----";
    const parts = [{ partId: "1", ...PLAIN }, { partId: "2", ...PLAIN }];
    const encrypted = { textBody: parts, htmlBody: parts, bodyValues: { 1: { value: armor }, 2: { value: "list footer" } } };
    expect(classifyMessageEncryption(encrypted)).toBe("inline_pgp");
    expect(extractMessageBodies(encrypted)).toEqual({ text: armor, html: null });
    const quoted = { textBody: parts, htmlBody: parts, bodyValues: { 1: { value: "See below" }, 2: { value: armor } } };
    expect(classifyMessageEncryption(quoted)).toBe("plain");
    expect(extractMessageBodies(quoted).text).toBe(`See below\n\n${armor}`);
  });
});

describe("withListedMailFiles", () => {
  it("lists a picture JMAP reports only among the body parts, once, with safe names", () => {
    const photo = { blobId: "photo", type: "image/jpeg", name: null, disposition: "inline", size: 9 };
    const message = {
      id: "m",
      textBody: [{ partId: "1", type: "text/plain" }, photo],
      htmlBody: [{ partId: "2", type: "text/html" }, photo, { blobId: "known", type: "image/png" }],
      attachments: [
        { blobId: "known", type: "image/png", name: "a.png" },
        { blobId: "file", type: "application/octet-stream", name: "report\u202efdp.exe" },
      ],
    };
    const listed = withListedMailFiles(message);
    expect(listed.attachments).toEqual([
      { blobId: "known", type: "image/png", name: "a.png" },
      { blobId: "file", type: "application/octet-stream", name: "reportfdp.exe" },
      { ...photo, name: "image.jpg" },
    ]);
    expect(withListedMailFiles(listed)).toEqual(listed);
  });

  it("leaves a list row without body parts as it is", () => {
    const row = { id: "m", hasAttachment: true };
    expect(withListedMailFiles(row)).toBe(row);
  });
});

it("reads the original of a readable message whose HTML names an attached picture", () => {
  const message = {
    id: "m",
    blobId: "original",
    size: 1000,
    htmlBody: [{ partId: "1", type: "text/html" }],
    bodyValues: { 1: { value: '<img src="cid:logo">' } },
    attachments: [{ blobId: "p", type: "image/png", cid: "logo" }],
  };
  expect(mailOriginalBlobId(message)).toBe("original");
  expect(mailOriginalBlobId({ ...message, size: MAX_MAIL_ORIGINAL_BYTES + 1 })).toBeNull();
  expect(mailOriginalBlobId({ ...message, attachments: [{ blobId: "p", type: "image/png" }] })).toBeNull();
  expect(mailOriginalBlobId({ ...message, bodyValues: { 1: { value: "<p>No picture</p>" } } })).toBeNull();
});
