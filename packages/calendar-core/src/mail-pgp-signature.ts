import { normalizeEmailAddress, parseRecipientString } from "./mail-addresses";
import {
  readMailMimeKeyPart,
  readMailMimeSignedParts,
  type MailMimeSignedParts,
} from "./mail-mime-parser";
import {
  mergeSignatureVerificationState,
  PGP_PUBLIC_KEY_BEGIN,
  currentMailVerificationKeyIds,
  isVerifiedMailSignature,
  resolveLayerSignatureVerificationState,
  type PgpSignatureVerification,
  type PgpSignatureVerificationState,
} from "./mail-pgp-layers";
import type { MailTrustObservedKey } from "./mail-key-continuity";
import { assertMailKeyAddress, readSenderPublicKeys, type MailSigningKey } from "./mail-pgp-key-inspection";

/** RFC 3156 micalg names of the RFC 9580 hash ids a signature may use; Ed25519 keys require SHA-512. */
const MICALG_BY_HASH_ID: Record<number, string> = { 8: "pgp-sha256", 9: "pgp-sha384", 10: "pgp-sha512" };

type DetachedSignature = { packets: ArrayLike<{ hashAlgorithm: number | null }> };

type SignatureKey = MailSigningKey & {
  getKeyIDs(): { toHex(): string }[];
};

type MailPgpSigningProvider<PrivateKey, Message, Signature extends DetachedSignature> = {
  createMessage: (input: { binary: Uint8Array }) => Promise<Message>;
  sign: (input: {
    message: Message;
    signingKeys: PrivateKey;
    detached: true;
    format: "armored";
  }) => Promise<string>;
  readSignature: (input: { armoredSignature: string }) => Promise<Signature>;
};

type AttachedKeyReader<Key> = {
  readKeys(input: { armoredKeys: string; config: { ignoreMalformedPackets: false } }): Promise<Key[]>;
  readKeys(input: { binaryKeys: Uint8Array<ArrayBuffer>; config: { ignoreMalformedPackets: false } }): Promise<Key[]>;
};

type MailPgpVerificationProvider<Key extends SignatureKey, Message, Signature extends DetachedSignature> = AttachedKeyReader<Key> & {
  createMessage: (input: { binary: Uint8Array }) => Promise<Message>;
  readSignature: (input: { armoredSignature: string }) => Promise<Signature>;
  readKey: (input: { armoredKey: string }) => Promise<Key>;
  verify: (input: {
    message: Message;
    signature: Signature;
    verificationKeys: Key | Key[];
    format: "binary";
  }) => Promise<{ signatures: PgpSignatureVerification[] }>;
};

/** A detached signature over exactly these bytes, with the vault key captured before any await, and the micalg naming its digest. */
export async function signMailDetached<PrivateKey, Message, Signature extends DetachedSignature>(
  input: { data: string },
  context: { signingKey: PrivateKey; isCurrent: () => boolean },
  provider: MailPgpSigningProvider<PrivateKey, Message, Signature>,
): Promise<{ armoredSignature: string; micalg: string }> {
  const assertCurrent = () => {
    if (!context.isCurrent()) throw new Error("Mail encryption session changed. Please try again.");
  };
  assertCurrent();
  const message = await provider.createMessage({ binary: new TextEncoder().encode(input.data) });
  assertCurrent();
  const armoredSignature = await provider.sign({
    message,
    signingKeys: context.signingKey,
    detached: true,
    format: "armored",
  });
  assertCurrent();
  const { packets } = await provider.readSignature({ armoredSignature });
  const micalg = packets.length === 1 ? MICALG_BY_HASH_ID[packets[0]?.hashAlgorithm ?? 0] : undefined;
  if (!micalg) throw new Error("Mail signature uses an unsupported digest.");
  return { armoredSignature, micalg };
}

/** A single, live public signing certificate with a self-certified user ID for the From address. */
async function readAttachedSenderKey<Key extends SignatureKey>(
  content: string,
  senderEmail: string,
  provider: AttachedKeyReader<Key>,
): Promise<Key | null> {
  const part = readMailMimeKeyPart(content);
  if (!part) return null;
  const config = { ignoreMalformedPackets: false } as const;
  let keys: Key[];
  if (typeof part === "string") {
    if (!part.startsWith(PGP_PUBLIC_KEY_BEGIN) || !part.endsWith("-----END PGP PUBLIC KEY BLOCK-----") ||
        part.includes("-----BEGIN", 1) || part.indexOf("-----END") !== part.lastIndexOf("-----END")) return null;
    keys = await provider.readKeys({ armoredKeys: part, config });
  } else {
    keys = await provider.readKeys({ binaryKeys: part, config });
  }
  const [key] = keys;
  if (keys.length !== 1 || !key || key.isPrivate()) return null;
  await key.verifyPrimaryKey();
  await assertMailKeyAddress(key, normalizeEmailAddress(parseRecipientString(senderEmail).email));
  await key.getSigningKey();
  return key;
}

type SenderKeys<Key> = {
  senderEmail?: string | null;
  senderPublicKeyArmored?: string;
  /** This account's current and earlier keys, given only for its own mail so what it signed before a rotation still verifies. */
  ownKeys?: readonly Key[];
};

async function verifyDetached<Key extends SignatureKey, Message, Signature extends DetachedSignature>(
  signed: MailMimeSignedParts,
  key: Key | Key[] | null,
  provider: MailPgpVerificationProvider<Key, Message, Signature>,
): Promise<PgpSignatureVerificationState> {
  const signature = await provider.readSignature({ armoredSignature: signed.armoredSignature }).catch(() => null);
  if (!signature || signature.packets.length !== 1) return "failed";
  if (!key) return "unverified";
  try {
    const message = await provider.createMessage({ binary: new TextEncoder().encode(signed.signedText) });
    const { signatures } = await provider.verify({ message, signature, verificationKeys: key, format: "binary" });
    if (signatures.length !== 1) return "failed";
    return await resolveLayerSignatureVerificationState({
      signatures,
      hasVerificationKey: true,
      currentVerificationKeyIds: currentMailVerificationKeyIds(key),
    });
  } catch {
    return "failed";
  }
}

/** An attachment never replaces a saved key, even if the signature fails against that key. */
async function inspectMimeSigner<Key extends SignatureKey, Message, Signature extends DetachedSignature>(
  input: SenderKeys<Key>,
  signed: MailMimeSignedParts | null,
  content: string,
  provider: MailPgpVerificationProvider<Key, Message, Signature>,
): Promise<{ state: PgpSignatureVerificationState; attachedSenderKey?: MailTrustObservedKey }> {
  const known = input.ownKeys?.length ? [...input.ownKeys] : input.senderPublicKeyArmored;
  if (known) {
    if (!signed) return { state: "not_signed" };
    const keys = Array.isArray(known) ? known : await readSenderPublicKeys(known, provider.readKey).catch(() => null);
    return { state: await verifyDetached(signed, keys, provider) };
  }
  const key = input.senderEmail
    ? await readAttachedSenderKey(content, input.senderEmail, provider).catch(() => null)
    : null;
  const state = signed ? await verifyDetached(signed, key, provider) : "not_signed";
  if (!key || (signed && state !== "verified")) return { state };
  return {
    state: signed ? "attached_key" : "not_signed",
    attachedSenderKey: { fingerprint: key.getFingerprint().toUpperCase(), publicKeyArmored: key.armor() },
  };
}

/** Checks a PGP/MIME signature against the sender's known key, else a key attached for the sender's address. */
export async function verifyMailMimeSignature<Key extends SignatureKey, Message, Signature extends DetachedSignature>(
  input: SenderKeys<Key> & { signed: MailMimeSignedParts },
  provider: MailPgpVerificationProvider<Key, Message, Signature>,
): Promise<PgpSignatureVerificationState> {
  return (await inspectMimeSigner(input, input.signed, input.signed.content, provider)).state;
}

/** Decrypted mail that is an RFC 3156 signed entity is read from its signed part, with that signature merged into the state. */
export async function resolveSignedMailContent<Key extends SignatureKey, Message, Signature extends DetachedSignature>(
  input: SenderKeys<Key> & {
    plaintext: string;
    signatureVerificationState: PgpSignatureVerificationState;
  },
  provider: MailPgpVerificationProvider<Key, Message, Signature>,
): Promise<{
  plaintext: string;
  signatureVerificationState: PgpSignatureVerificationState;
  hasVerifiedSignature: boolean;
  attachedSenderKey?: MailTrustObservedKey;
}> {
  let plaintext = input.plaintext;
  try {
    const signed = readMailMimeSignedParts(plaintext);
    if (signed) plaintext = signed.content;
    const signer = await inspectMimeSigner(input, signed, plaintext, provider);
    const signatureVerificationState = mergeSignatureVerificationState(input.signatureVerificationState, signer.state);
    return {
      plaintext,
      signatureVerificationState,
      hasVerifiedSignature: isVerifiedMailSignature(signatureVerificationState),
      ...(input.signatureVerificationState === "not_signed" && signer.attachedSenderKey
        ? { attachedSenderKey: signer.attachedSenderKey } : {}),
    };
  } catch {
    return { plaintext, signatureVerificationState: "failed", hasVerifiedSignature: false };
  }
}
