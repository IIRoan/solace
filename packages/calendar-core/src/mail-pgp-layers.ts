import { fitsMailUtf8ByteLimit, MAX_MAIL_MIME_HEADER_BYTES } from "./mail-mime-limits";
export const PGP_MESSAGE_BEGIN = "-----BEGIN PGP MESSAGE-----";
export const PGP_MESSAGE_END = "-----END PGP MESSAGE-----";
export const PGP_PUBLIC_KEY_BEGIN = "-----BEGIN PGP PUBLIC KEY BLOCK-----";

/** Some stored messages retain the publickey filename prefix but lose the extension or MIME type. */
export function hasMailKeyFileHint(filename: string | null | undefined): boolean {
  return /(?:\.asc$|^public[ -]?key\b)/i.test(filename?.trim() ?? "");
}

export const MAX_PGP_DECRYPT_LAYERS = 4;

/** "attached_key": the signature matches only a key the message itself carries for the sender's address. */
export type PgpSignatureVerificationState =
  | "not_signed"
  | "unverified"
  | "attached_key"
  | "verified"
  | "verified_previous"
  | "failed";

export type PgpSignatureVerification = {
  verified: Promise<unknown>;
  keyID?: { toHex(): string };
};

type VerificationKey = { getKeyIDs(): { toHex(): string }[] };

/** Sender and vault histories put the current key first; include its signing subkeys when identifying a verified signature. */
export function currentMailVerificationKeyIds(
  keys: VerificationKey | VerificationKey[] | undefined,
): string[] | undefined {
  return Array.isArray(keys) && keys.length > 1
    ? keys[0]?.getKeyIDs().map((id) => id.toHex())
    : undefined;
}

export function isVerifiedMailSignature(
  state: PgpSignatureVerificationState | undefined,
): boolean {
  return state === "verified" || state === "verified_previous";
}

/** True when the armor is the whole text; one the server cut short has no END yet. */
export function isArmoredPgpText(value: string | null | undefined): value is string {
  const text = value?.trim() ?? "";
  return text.startsWith(PGP_MESSAGE_BEGIN) && (text.endsWith(PGP_MESSAGE_END) || !text.includes(PGP_MESSAGE_END));
}

/** True when an armored block includes both BEGIN and END markers. */
export function isCompleteArmoredPgpMessage(
  value: string | null | undefined,
): boolean {
  return (
    typeof value === "string" &&
    value.includes(PGP_MESSAGE_BEGIN) &&
    value.includes(PGP_MESSAGE_END)
  );
}

/** One complete armored message on lines of its own with readable text around it, as inline-PGP replies and footers leave it. */
export function splitEmbeddedPgp(
  text: string | null | undefined,
): { armored: string; before: string; after: string } | null {
  const [before = "", rest, ...moreStarts] = (text ?? "").split(PGP_MESSAGE_BEGIN);
  const [armor, after, ...moreEnds] = (rest ?? "").split(PGP_MESSAGE_END);
  if (armor === undefined || after === undefined || moreStarts.length + moreEnds.length > 0) return null;
  if (before.includes(PGP_MESSAGE_END) || !(before.trim() || after.trim())) return null;
  // The opened text keeps lines of its own, apart from the text around it.
  if (!/(?:^|\n)$/.test(before) || !/^[ \t]*(?:\r?\n|$)/.test(after)) return null;
  return { armored: PGP_MESSAGE_BEGIN + armor + PGP_MESSAGE_END, before, after };
}

export async function resolveLayerSignatureVerificationState(input: {
  signatures: PgpSignatureVerification[] | undefined;
  hasVerificationKey: boolean;
  currentVerificationKeyIds?: readonly string[];
}): Promise<PgpSignatureVerificationState> {
  if (!Array.isArray(input.signatures) || input.signatures.length === 0) {
    return "not_signed";
  }

  if (!input.hasVerificationKey) {
    await Promise.allSettled(
      input.signatures.map((signature) => signature.verified),
    );
    return "unverified";
  }

  try {
    await Promise.all(input.signatures.map((signature) => signature.verified));
    // The issuer ID alone is untrusted; attribute it to a key only after cryptographic verification succeeds.
    const currentIds = input.currentVerificationKeyIds;
    if (currentIds) {
      let previous = false;
      for (const signature of input.signatures) {
        const keyId = signature.keyID?.toHex();
        if (!keyId) return "unverified";
        if (!currentIds.includes(keyId)) previous = true;
      }
      if (previous) return "verified_previous";
    }
    return "verified";
  } catch {
    return "failed";
  }
}

export function mergeSignatureVerificationState(
  current: PgpSignatureVerificationState,
  layer: PgpSignatureVerificationState,
): PgpSignatureVerificationState {
  if (current === "failed" || layer === "failed") {
    return "failed";
  }
  if (current === "verified_previous" || layer === "verified_previous") {
    return "verified_previous";
  }
  if (current === "verified" || layer === "verified") {
    return "verified";
  }
  if (current === "attached_key" || layer === "attached_key") {
    return "attached_key";
  }
  if (current === "unverified" || layer === "unverified") {
    return "unverified";
  }
  return "not_signed";
}

export const MAX_PGP_DECRYPT_BYTES = 96 * 1024 * 1024;
export const MAX_PGP_ENVELOPE_BYTES = 128 * 1024 * 1024;

export function getPgpMimeEnvelopeContentType(
  plaintext: string,
): string | null {
  const prefix = plaintext.slice(0, MAX_MAIL_MIME_HEADER_BYTES + 4);
  const separator = /\r?\n\r?\n/.exec(prefix);
  if (!separator) return null;
  const lines = prefix
    .slice(0, separator.index)
    .replace(/\r?\n[ \t]+/g, " ")
    .split(/\r?\n/);
  const headers = lines.filter((line) => /^Content-Type:/i.test(line));
  const value =
    headers.length === 1
      ? headers[0]?.slice("Content-Type:".length).trim()
      : undefined;
  return value && /^multipart\/encrypted(?:\s*;|\s*$)/i.test(value)
    ? value
    : null;
}

export function resolveNestedPgpMimeCiphertext(input: {
  contentType: string;
  parts: { type: string; body: string }[];
}): string | null {
  if (!/^multipart\/encrypted(?:\s*;|\s*$)/i.test(input.contentType.trim()))
    return null;
  const [control, payload] = input.parts;
  if (
    input.parts.length !== 2 ||
    control?.type.toLowerCase() !== "application/pgp-encrypted" ||
    payload?.type.toLowerCase() !== "application/octet-stream" ||
    !/^Version:\s*1$/i.test(control.body.trim())
  ) {
    throw new Error("Encrypted MIME control parts are invalid.");
  }
  const armored = payload.body.trim();
  if (
    !armored.startsWith(PGP_MESSAGE_BEGIN) ||
    !armored.endsWith(PGP_MESSAGE_END)
  ) {
    throw new Error("Encrypted MIME ciphertext is invalid.");
  }
  return armored;
}

export async function decryptPgpMessageLayers(input: {
  armoredMessage: string;
  currentVerificationKeyIds?: readonly string[];
  decryptLayer: (armoredMessage: string) => Promise<{
    plaintext: string;
    signatures?: PgpSignatureVerification[];
    hasVerificationKey: boolean;
  }>;
  extractMimeCiphertext: (
    plaintext: string,
  ) => Promise<string | null> | string | null;
}) {
  let current = input.armoredMessage.trim();
  let signatureVerificationState: PgpSignatureVerificationState = "not_signed";
  const signatureVerificationLayers: PgpSignatureVerificationState[] = [];
  for (let layer = 0; layer < MAX_PGP_DECRYPT_LAYERS; layer += 1) {
    if (!fitsMailUtf8ByteLimit(current, MAX_PGP_ENVELOPE_BYTES)) {
      throw new Error("Encrypted message exceeds the decryption size limit.");
    }
    const decrypted = await input.decryptLayer(current);
    const plaintext = decrypted.plaintext;
    if (!plaintext)
      throw new Error("PGP decryption did not return any plaintext.");
    if (
      !fitsMailUtf8ByteLimit(plaintext, MAX_PGP_DECRYPT_BYTES)
    ) {
      throw new Error("Encrypted message exceeds the decryption size limit.");
    }
    const state = await resolveLayerSignatureVerificationState({
      signatures: decrypted.signatures,
      hasVerificationKey: decrypted.hasVerificationKey,
      currentVerificationKeyIds: input.currentVerificationKeyIds,
    });
    signatureVerificationLayers.push(state);
    signatureVerificationState = mergeSignatureVerificationState(
      signatureVerificationState,
      state,
    );
    const trimmed = plaintext.trim();
    const nested =
      trimmed.startsWith(PGP_MESSAGE_BEGIN) && trimmed.endsWith(PGP_MESSAGE_END)
        ? trimmed
        : await input.extractMimeCiphertext(plaintext);
    if (!nested) {
      return {
        plaintext,
        signatureVerificationState,
        signatureVerificationLayers,
        hasVerifiedSignature: isVerifiedMailSignature(signatureVerificationState),
      };
    }
    current = nested;
  }
  throw new Error("Encrypted message exceeds the decryption layer limit.");
}

type DecompressionLimit = { maxDecompressedMessageSize: number };

export function decryptMailLayers<PrivateKey, Key extends VerificationKey, Message>(
  input: {
    armoredMessage: string;
    decryptionKeys: PrivateKey[];
    verificationKeys: Key | Key[] | undefined;
    extractMimeCiphertext: (plaintext: string) => string | null;
    decodePlaintext: (bytes: Uint8Array) => string;
  },
  openpgp: {
    readMessage(options: { armoredMessage: string; config: DecompressionLimit }): Promise<Message>;
    decrypt(options: {
      message: Message;
      decryptionKeys: PrivateKey[];
      verificationKeys: Key | Key[] | undefined;
      format: "binary";
      config: DecompressionLimit;
    }): Promise<{ data: string | Uint8Array; signatures: PgpSignatureVerification[] }>;
  },
) {
  return decryptPgpMessageLayers({
    armoredMessage: input.armoredMessage,
    currentVerificationKeyIds: currentMailVerificationKeyIds(input.verificationKeys),
    extractMimeCiphertext: input.extractMimeCiphertext,
    decryptLayer: async (armoredMessage) => {
      const decrypted = await openpgp.decrypt({
        message: await openpgp.readMessage({
          armoredMessage,
          config: { maxDecompressedMessageSize: MAX_PGP_DECRYPT_BYTES },
        }),
        decryptionKeys: input.decryptionKeys,
        verificationKeys: input.verificationKeys,
        format: "binary",
        config: { maxDecompressedMessageSize: MAX_PGP_DECRYPT_BYTES },
      });
      return {
        plaintext: typeof decrypted.data === "string" ? decrypted.data : input.decodePlaintext(decrypted.data),
        signatures: decrypted.signatures,
        hasVerificationKey: Boolean(input.verificationKeys),
      };
    },
  });
}
