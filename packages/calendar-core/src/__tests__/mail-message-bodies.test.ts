import { describe, expect, it } from "@jest/globals";
import { messageHasVisibleAttachments } from "../mail-message-bodies";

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
