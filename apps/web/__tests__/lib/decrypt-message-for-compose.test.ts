import { expect, it, jest } from "@jest/globals";
import { isUneditableDraft } from "@workspace/calendar-core";
import { decryptMessageForCompose } from "@/lib/mail/decrypt-message-for-compose";

jest.mock("@/lib/mail/worker-client", () => ({
  mailCryptoWorkerClient: {
    decryptMessage: async () => ({
      plaintext: null,
      html: null,
      attachments: [{ filename: "beach.jpg", mimeType: "image/jpeg", content: new Uint8Array([1]) }],
      signatureVerificationState: "not_signed",
    }),
  },
}));
jest.mock("@/lib/mail/mail-sender-verification", () => ({
  assertMailVerificationContext: () => undefined,
  captureMailVerificationContext: () => ({ fingerprint: "A" }),
  resolveMailSenderVerification: async () => ({}),
}));

it("reports the files of an inline PGP draft, so one that holds nothing else is never opened over", async () => {
  const armored = "-----BEGIN PGP MESSAGE-----\n\nsynthetic\n-----END PGP MESSAGE-----";
  const input = {
    message: { id: "draft", textBody: [{ partId: "t" }], bodyValues: { t: { value: armored } } },
    config: null,
  } as unknown as Parameters<typeof decryptMessageForCompose>[0]; // The client and session are unused: the armor is in the body.
  expect(isUneditableDraft(await decryptMessageForCompose({ ...input, editable: true }))).toBe(true);
  expect((await decryptMessageForCompose(input)).attachments).toEqual([]);
});
