import {
  isPostQuantumMailKey,
  hasPostQuantumMailSignatures,
} from "./mail-key-rotation";
import { PGP_PUBLIC_KEY_BEGIN } from "./mail-pgp-layers";
import { CRYPTO_POLICY } from "./crypto-policy";
import { normalizeEmailAddress } from "./mail-addresses";
import {
  MAIL_TRUST_MAX_PREVIOUS_KEYS,
  type MailTrustInspectedKey,
} from "./mail-key-continuity";

export const MAIL_PGP_KEY_GENERATION_PROFILE = {
  type: "ecc",
  curve: "curve25519Legacy",
} as const;

type KeyIdentity = { equals(other: KeyIdentity): boolean };

type UserVerification = { userID: string | null; keyID: KeyIdentity; valid: boolean | null };

export type MailSigningKey = {
  verifyPrimaryKey(): Promise<void>;
  isPrivate(): boolean;
  getFingerprint(): string;
  getKeyID(): KeyIdentity;
  armor(): string;
  getSigningKey(): Promise<unknown>;
  verifyAllUsers(): Promise<UserVerification[]>;
};

type InspectablePublicKey<Key> = MailSigningKey & {
  keyPacket: { algorithm: number; version: number };
  subkeys: { keyPacket: { algorithm: number } }[];
  update(source: Key): Promise<Key>;
  getEncryptionKey(): Promise<unknown>;
  verifyAllUsers(keys?: Key[]): Promise<UserVerification[]>;
};

/** The keys a sender-key value holds: the sender's key, then the earlier keys pinned before a rotation. */
export function splitArmoredPublicKeys(armored: string): string[] {
  const blocks = armored
    .split(PGP_PUBLIC_KEY_BEGIN)
    .slice(1)
    .map((block) => `${PGP_PUBLIC_KEY_BEGIN}${block}`);
  if (blocks.length === 0 || blocks.length > MAIL_TRUST_MAX_PREVIOUS_KEYS + 2)
    throw new Error("Invalid public mail key.");
  return blocks;
}

/** Reads every key a sender-key value holds. */
export function readSenderPublicKeys<Key>(
  armored: string,
  readKey: (input: { armoredKey: string }) => Promise<Key>,
): Promise<Key[]> {
  return Promise.all(
    splitArmoredPublicKeys(armored).map((armoredKey) =>
      readKey({ armoredKey }),
    ),
  );
}

/** The address a user ID names: the whole ID or one terminal `<address>`, as the API's rotation check reads it. */
export function userIdAddress(userID: string): string | null {
  const match =
    /^(?:[^<>]*<([^\s@<>]+@[^\s@<>]+)>|([^\s@<>]+@[^\s@<>]+))$/.exec(
      userID.trim(),
    );
  const address = match?.[1] ?? match?.[2];
  return address ? normalizeEmailAddress(address) : null;
}

function namesAddress(userID: string | null, address: string): boolean {
  return (
    typeof userID === "string" &&
    userIdAddress(userID) === normalizeEmailAddress(address)
  );
}

/** An address in an uncertified or revoked user ID cannot establish who a key belongs to. */
export async function assertMailKeyAddress(key: MailSigningKey, address: string): Promise<void> {
  const users = await key.verifyAllUsers();
  if (!users.some((user) =>
    user.valid === true && user.keyID.equals(key.getKeyID()) && namesAddress(user.userID, address)
  )) throw new Error("The mail key does not name this address.");
}

/** A rotation proof: `key` certifies a user ID naming `address` itself, and `known`'s primary certified that same user ID. */
async function isCertifiedSuccessor<Key extends InspectablePublicKey<Key>>(
  key: Key,
  known: Key,
  address: string,
): Promise<boolean> {
  await known.verifyPrimaryKey();
  if (isPostQuantumMailKey(known) && !isPostQuantumMailKey(key)) return false;
  if (hasPostQuantumMailSignatures(known) && !hasPostQuantumMailSignatures(key))
    return false;
  const [own, vouched] = await Promise.all([
    key.verifyAllUsers(),
    key.verifyAllUsers([known]),
  ]);
  const ownUserIDs = new Set(
    own
      .filter(
        (result) =>
          result.valid === true &&
          result.keyID.equals(key.getKeyID()) &&
          namesAddress(result.userID, address),
      )
      .map((result) => result.userID),
  );
  return vouched.some(
    (result) =>
      result.valid === true &&
      result.keyID.equals(known.getKeyID()) &&
      ownUserIDs.has(result.userID),
  );
}

export async function inspectMailPublicKey<
  Key extends InspectablePublicKey<Key>,
>(
  input: {
    armoredKey: string;
    knownArmoredKey?: string;
    forEncryption: boolean;
    savedSigner?: boolean;
    /** The pinned address a replacement must be certified for by the known key. */
    certifiedAddress?: string;
  },
  provider: { readKey: (input: { armoredKey: string }) => Promise<Key> },
): Promise<MailTrustInspectedKey> {
  const read = async (armoredKey: string) => {
    if (
      armoredKey.length > CRYPTO_POLICY.openPgp.maxPublicKeyChars ||
      !armoredKey.trimStart().startsWith(PGP_PUBLIC_KEY_BEGIN)
    )
      throw new Error("Invalid public mail key.");
    const key = await provider.readKey({ armoredKey });
    if (key.isPrivate()) throw new Error("Invalid public mail key.");
    return key;
  };
  let key = await read(input.armoredKey);
  const fingerprint = key.getFingerprint().toUpperCase();
  let certifiedByKnown = false;
  if (input.knownArmoredKey) {
    const known = await read(input.knownArmoredKey);
    if (known.getFingerprint().toUpperCase() === fingerprint)
      key = await known.update(key);
    else if (input.certifiedAddress)
      certifiedByKnown = await isCertifiedSuccessor(
        key,
        known,
        input.certifiedAddress,
      ).catch(() => false);
  }
  // For a previously approved certificate, OpenPGP verifies the key at signature time.
  // Never apply that exception to a new certificate, an update, or an encryption key.
  const address = input.certifiedAddress;
  const historical = input.savedSigner && address && !input.knownArmoredKey && !input.forEncryption;
  if (!historical) await key.verifyPrimaryKey();
  if (address && (!input.knownArmoredKey || !input.forEncryption)) {
    await assertMailKeyAddress(key, address);
    if (!input.forEncryption && !historical) await key.getSigningKey();
  }
  if (input.forEncryption) await key.getEncryptionKey();
  if (key.getFingerprint().toUpperCase() !== fingerprint)
    throw new Error("Invalid public mail key.");
  return {
    fingerprint,
    publicKeyArmored: key.armor(),
    ...(certifiedByKnown ? { certifiedByKnown } : {}),
  };
}
