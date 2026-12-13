import { encryptMailForRecipients } from "../mail-pgp-encryption";

it("copies provider session bytes into an independent AES-256 buffer", async () => {
  const generated = new Uint8Array(32).fill(7);
  const key = {
    keyPacket: { version: 6, algorithm: 30 },
    subkeys: [{ keyPacket: { algorithm: 35 } }],
  };
  let captured: Uint8Array | undefined;
  await encryptMailForRecipients(
    {
      plaintext: "Invented content",
      recipientPublicKeysArmored: ["fixture"],
      requirePostQuantum: true,
    },
    { signingKey: "fixture", isCurrent: () => true },
    {
      readKey: async () => key,
      generateSessionKey: async () => ({
        data: generated,
        algorithm: "aes256",
      }),
      createMessage: async () => {
        generated.fill(9);
        return "fixture";
      },
      encrypt: async ({ sessionKey }) => {
        captured = sessionKey?.data;
        expect(captured).not.toBe(generated);
        expect(captured).toEqual(new Uint8Array(32).fill(7));
        return "sealed";
      },
    },
  );
  expect(captured?.buffer).toBeInstanceOf(ArrayBuffer);
});
