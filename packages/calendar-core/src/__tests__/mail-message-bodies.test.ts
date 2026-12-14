import { describe, expect, it } from "@jest/globals";
import { MAX_MAIL_MIME_BYTES } from "../mail-mime-limits";
import { classifyMessageEncryption, hasMailMimeSignature, mailSignatureBlobId, messageHasVisibleAttachments } from "../mail-message-bodies";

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

it("uses the complete original blob for signed MIME and key attachments only within the read budget", () => {
  const message = { id: "m", blobId: "original" };
  const signed = {
    ...message,
    bodyStructure: {
      type: "multipart/signed",
      subParts: [{ type: "text/plain", blobId: "body" }, { type: "application/pgp-signature" }],
    },
  };
  expect(hasMailMimeSignature(signed)).toBe(true);
  expect(mailSignatureBlobId(signed)).toBe("original");
  expect(mailSignatureBlobId({ ...signed, size: MAX_MAIL_MIME_BYTES + 1 })).toBeNull();
  expect(mailSignatureBlobId(message)).toBeNull();
  const key = { ...message, attachments: [{ name: "publickey - sender - 0123.asc", type: "application/pgp-keys" }] };
  expect(classifyMessageEncryption(key)).toBe("plain");
  expect(mailSignatureBlobId(key)).toBe("original");
  expect(mailSignatureBlobId({ ...key, bodyStructure: { type: "multipart/encrypted" } })).toBeNull();
  expect(mailSignatureBlobId({ ...message, attachments: [{ name: "sender.ASC" }] })).toBe("original");
  const archived = { ...message, attachments: [{ name: "publickey - sender - 0123", type: "application/octet-stream" }] };
  expect(classifyMessageEncryption(archived)).toBe("plain");
  expect(mailSignatureBlobId(archived)).toBe("original");
  expect(mailSignatureBlobId({ ...message, attachments: [{ name: "report.pdf" }] })).toBeNull();
});
