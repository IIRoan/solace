import { isPostQuantumMailKey, type MailKeyShape } from "./mail-key-rotation";
import { AES_GCM_KEY_BYTES, CRYPTO_POLICY } from "./crypto-policy";

export type MailRecipientEncryptionInput = {
  plaintext: string;
  recipientPublicKeysArmored: string[];
  requirePostQuantum?: boolean;
};

type MailPgpEncryptionProvider<PublicKey, PrivateKey, Message> = {
  readKey: (input: { armoredKey: string }) => Promise<PublicKey>;
  createMessage: (input: { text: string }) => Promise<Message>;
  generateSessionKey?: (input: {
    encryptionKeys: PublicKey[];
    config: { preferredSymmetricAlgorithm: number };
  }) => Promise<{
    data: Uint8Array;
    algorithm: string;
    aeadAlgorithm?: string;
  }>;
  encrypt: (input: {
    message: Message;
    encryptionKeys: PublicKey[];
    signingKeys: PrivateKey;
    wildcard: true;
    format: "armored";
    sessionKey?: {
      data: Uint8Array<ArrayBuffer>;
      algorithm: "aes256";
      aeadAlgorithm?: "ocb" | "gcm" | "eax";
    };
  }) => Promise<string>;
};

/** Every platform seals with anonymous recipient packets and the signing context captured before any await. */
export async function encryptMailForRecipients<
  PublicKey extends MailKeyShape,
  PrivateKey,
  Message,
>(
  input: MailRecipientEncryptionInput,
  context: { signingKey: PrivateKey; isCurrent: () => boolean },
  provider: MailPgpEncryptionProvider<PublicKey, PrivateKey, Message>,
): Promise<{ armoredMessage: string }> {
  const assertCurrent = () => {
    if (!context.isCurrent()) {
      throw new Error("Mail encryption session changed. Please try again.");
    }
  };
  assertCurrent();
  const encryptionKeys = await Promise.all(
    input.recipientPublicKeysArmored.map((armoredKey) =>
      provider.readKey({ armoredKey }),
    ),
  );
  assertCurrent();
  if (
    input.requirePostQuantum &&
    (encryptionKeys.length === 0 || !encryptionKeys.every(isPostQuantumMailKey))
  )
    throw new Error(
      "A recipient needs updated encryption before this message can be sent with post-quantum protection.",
    );
  let sessionKey: Parameters<typeof provider.encrypt>[0]["sessionKey"];
  if (input.requirePostQuantum) {
    if (!provider.generateSessionKey)
      throw new Error(
        "This encryption provider cannot enforce AES-256 protection.",
      );
    const selected = await provider.generateSessionKey({
      encryptionKeys,
      config: { preferredSymmetricAlgorithm: CRYPTO_POLICY.openPgp.aes256 },
    });
    assertCurrent();
    const aead = selected.aeadAlgorithm;
    if (
      selected.algorithm !== "aes256" ||
      selected.data.byteLength !== AES_GCM_KEY_BYTES ||
      (aead !== undefined && aead !== "ocb" && aead !== "gcm" && aead !== "eax")
    )
      throw new Error(
        "These recipients cannot use AES-256 post-quantum protection.",
      );
    sessionKey = {
      data: new Uint8Array(selected.data),
      algorithm: "aes256",
    };
    if (aead === "ocb" || aead === "gcm" || aead === "eax")
      sessionKey.aeadAlgorithm = aead;
  }
  const message = await provider.createMessage({ text: input.plaintext });
  assertCurrent();
  const armoredMessage = await provider.encrypt({
    message,
    encryptionKeys,
    signingKeys: context.signingKey,
    wildcard: true,
    format: "armored",
    ...(sessionKey ? { sessionKey } : {}),
  });
  assertCurrent();
  return { armoredMessage };
}
