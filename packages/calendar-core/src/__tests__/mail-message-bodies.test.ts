import { describe, expect, it } from "@jest/globals";
import { resolveMailAttachmentEncryption, MAX_MAIL_SIGNATURE_BYTES, classifyMessageEncryption, hasMailMimeSignature, mailSignatureBlobId, messageHasVisibleAttachments } from "../mail-message-bodies";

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
  const message = { id: "m", blobId: "original", size: MAX_MAIL_SIGNATURE_BYTES };
  const signed = {
    ...message,
    bodyStructure: {
      type: "multipart/signed",
      subParts: [{ type: "text/plain", blobId: "body" }, { type: "application/pgp-signature" }],
    },
  };
  expect(hasMailMimeSignature(signed)).toBe(true);
  expect(mailSignatureBlobId(signed)).toBe("original");
  for (const size of [undefined, 0, -1, 0.1, NaN, MAX_MAIL_SIGNATURE_BYTES + 1]) {
    expect(mailSignatureBlobId({ ...signed, size })).toBeNull();
  }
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
