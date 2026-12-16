import { MAIL_TRUST_MAX_PREVIOUS_KEYS } from "./mail-key-continuity";
import type { Schema } from "@workspace/api-contracts";
import type { MailVaultKdfParams } from "./mail-types";
import { CRYPTO_POLICY } from "./crypto-policy";

/** Vault version 2 holds a post-quantum current key and every earlier key, all under a fresh vault secret. */
export const MAIL_PQ_VAULT_VERSION = 2;
/** Version 3 adds ML-DSA-65+Ed25519 signatures without changing the account-root generation. */
export const MAIL_PQ_SIGNED_VAULT_VERSION = 3;

/** A version 2 vault secret is sealed under the version 2 account key, never the account key it replaced. */
export const MAIL_PQ_VAULT_WRAP_ALGORITHM = "e2ee-account-key-v2";
/** RFC 9980 ML-KEM-768+X25519, the same codepoint in every OpenPGP implementation. */
export const ML_KEM_768_X25519 = CRYPTO_POLICY.openPgp.mlKem768X25519;
/** The vault secret is 256 random bits, so key stretching would only slow every unlock. */
export const MAIL_VAULT_KEY_S2K_CONFIG = { s2kIterationCountByte: 0 } as const;
/** RFC 9580 Ed25519, the signing-only primary of every generated mail key. */
const ED25519 = CRYPTO_POLICY.openPgp.ed25519;
const ML_DSA_65_ED25519 = CRYPTO_POLICY.openPgp.mlDsa65Ed25519;

export type MailVaultPreviousKey = {
  publicKeyFingerprint: string;
  /** Protected by the vault's current secret, never by the secret it had before. */
  privateKeyArmored: string;
};

export type RotatableMailVault = {
  publicKeyArmored: string;
  publicKeyFingerprint: string;
  encryptedPrivateKeyArmored: string;
  vaultVersion: number;
  createdAt: string;
  previousKeys?: MailVaultPreviousKey[];
};

export type SealedMailVault = {
  encryptedVaultB64: string;
  kdf: string;
  kdfParams: MailVaultKdfParams;
};

export type StoredMailVault = SealedMailVault & {
  vaultVersion: number;
  wrappedSecret?: string | null;
  wrapAlgorithm?: string | null;
};

export type OpenedMailVault<Vault> = {
  vault: Vault;
  passphrase: string;
  stored: StoredMailVault;
};

export type MailKeyRotationRequest = Schema<"MailKeyRotationRequest">;

type KeyWithAlgorithm = { keyPacket: { algorithm: number } };
export type MailKeyShape = {
  keyPacket: { algorithm: number; version: number };
  subkeys: KeyWithAlgorithm[];
};

type RekeyablePrivateKey = MailKeyShape & {
  isDecrypted(): boolean;
  getFingerprint(): string;
  armor(): string;
};

type CertifyingKey<Key> = {
  signAllUsers(keys: Key[]): Promise<Key>;
  toPublic(): { armor(): string };
};

export type RekeyedMailKeys = {
  publicKeyArmored: string;
  privateKeyArmored: string;
  fingerprint: string;
  previousKeys: MailVaultPreviousKey[];
};

/** Whether this OpenPGP build knows ML-KEM-768+X25519; without it a vault keeps its key instead of getting a classical one. */
export function supportsPostQuantumMailKeys(provider: {
  enums: { publicKey: object };
}): boolean {
  return Object.values(provider.enums.publicKey).includes(ML_KEM_768_X25519);
}

export function supportsPostQuantumMailSignatures(provider: {
  enums: { publicKey: object };
}): boolean {
  return (
    supportsPostQuantumMailKeys(provider) &&
    Object.values(provider.enums.publicKey).includes(ML_DSA_65_ED25519)
  );
}

/** Both supported generations encrypt only with ML-KEM-768+X25519; signatures are classified independently. */
export function isPostQuantumMailKey(key: MailKeyShape): boolean {
  const [subkey, ...extra] = key.subkeys;
  return (
    ((key.keyPacket.version === 4 && key.keyPacket.algorithm === ED25519) ||
      (key.keyPacket.version === 6 &&
        key.keyPacket.algorithm === ML_DSA_65_ED25519)) &&
    subkey?.keyPacket.algorithm === ML_KEM_768_X25519 &&
    extra.length === 0
  );
}

export function hasPostQuantumMailSignatures(key: MailKeyShape): boolean {
  return (
    isPostQuantumMailKey(key) &&
    key.keyPacket.version === 6 &&
    key.keyPacket.algorithm === ML_DSA_65_ED25519
  );
}

/** A version 2 vault's secret opens only under the current version 2 account key, never a retired one, whatever the wrapper claims. */
export function canOpenMailVaultSecret(input: {
  vaultVersion: number;
  wrapperVersion: number;
  accountKeyVersion: number;
}): boolean {
  return (
    input.vaultVersion < MAIL_PQ_VAULT_VERSION ||
    (input.wrapperVersion === 2 && input.accountKeyVersion === 2)
  );
}

/** Mail resolved as this account's own also checks against its earlier keys, so what it signed before a rotation still verifies; every other sender keeps its one pinned key. */
export function mailVerificationKeys<
  Sender extends { getFingerprint(): string },
  Public,
>(
  sender: Sender | Sender[] | undefined,
  ownKeys: readonly { getFingerprint(): string; toPublic(): Public }[],
  senderIsSelf: boolean,
): Sender | Sender[] | Public[] | undefined {
  const [current] = ownKeys;
  const single = Array.isArray(sender)
    ? sender.length === 1
      ? sender[0]
      : undefined
    : sender;
  return senderIsSelf &&
    single &&
    current &&
    single.getFingerprint() === current.getFingerprint()
    ? ownKeys.map((key) => key.toPublic())
    : sender;
}

/** The stored record and the vault it decrypts to must agree on the generation, so a server cannot relabel one. */
export function assertMailVaultGeneration(
  recordVaultVersion: number,
  vault: { vaultVersion: number },
): void {
  if (recordVaultVersion !== vault.vaultVersion)
    throw new Error("The stored mail vault does not match its version.");
}

type MailKeyGenerator = {
  enums: { publicKey: object };
  generateKey: (
    options: never,
  ) => Promise<{ privateKey: string; publicKey: string }>;
};

/** RFC 9980 §7.1: the key prefers AES-256 (9) with OCB (2) and advertises SEIPDv2, which mail sealed to it alone then uses. */
const POST_QUANTUM_KEY_CONFIG = {
  ...MAIL_VAULT_KEY_S2K_CONFIG,
  aeadProtect: true,
  preferredSymmetricAlgorithm: CRYPTO_POLICY.openPgp.aes256,
  preferredAEADAlgorithm: CRYPTO_POLICY.openPgp.ocb,
};

export async function generatePostQuantumMailKey(
  input: {
    userIDs: { name: string; email: string }[];
    passphrase: string;
  },
  provider: MailKeyGenerator,
): Promise<{ privateKey: string; publicKey: string }> {
  if (!supportsPostQuantumMailKeys(provider))
    throw new Error("This OpenPGP build cannot create post-quantum mail keys.");
  if (!supportsPostQuantumMailSignatures(provider))
    throw new Error(
      "This OpenPGP build cannot create post-quantum mail signatures.",
    );
  const options = {
    type: "pqc",
    // OpenPGP mutates subkey options, including passphrases, so every generation needs its own descriptor.
    subkeys: [{ type: "pqc" }],
    userIDs: input.userIDs,
    passphrase: input.passphrase,
    config: {
      ...POST_QUANTUM_KEY_CONFIG,
      v6Keys: true,
    },
    format: "armored",
  };
  // Typings of OpenPGP.js releases without ML-KEM lack the "pqc" type, and those builds stop above.
  return provider.generateKey(options as never);
}

/** Opens every vault key with the old secret, makes the new key certified by each of them, and protects all of them with the new secret only. */
export async function rekeyMailKeys<
  Key extends RekeyablePrivateKey & CertifyingKey<Key>,
>(
  input: {
    vault: RotatableMailVault;
    passphrase: string;
    newPassphrase: string;
    userIDs: { name: string; email: string }[];
  },
  provider: MailKeyGenerator & {
    readPrivateKey: (input: { armoredKey: string }) => Promise<Key>;
    decryptKey: (input: {
      privateKey: Key;
      passphrase: string;
    }) => Promise<Key>;
    encryptKey: (input: {
      privateKey: Key;
      passphrase: string;
      config: typeof MAIL_VAULT_KEY_S2K_CONFIG;
    }) => Promise<Key>;
  },
): Promise<RekeyedMailKeys> {
  if (!supportsPostQuantumMailKeys(provider))
    throw new Error("This OpenPGP build cannot create post-quantum mail keys.");
  const previousKeys: MailVaultPreviousKey[] = [];
  const certifiers: Key[] = [];
  for (const armoredKey of [
    input.vault.encryptedPrivateKeyArmored,
    ...(input.vault.previousKeys ?? []).map((key) => key.privateKeyArmored),
  ]) {
    let key = await provider.readPrivateKey({ armoredKey });
    const fingerprint = key.getFingerprint().toUpperCase();
    if (
      previousKeys.some((known) => known.publicKeyFingerprint === fingerprint)
    )
      continue;
    if (!key.isDecrypted())
      key = await provider.decryptKey({
        privateKey: key,
        passphrase: input.passphrase,
      });
    certifiers.push(key);
    const protectedKey = await provider.encryptKey({
      privateKey: key,
      passphrase: input.newPassphrase,
      config: MAIL_VAULT_KEY_S2K_CONFIG,
    });
    previousKeys.push({
      publicKeyFingerprint: fingerprint,
      privateKeyArmored: protectedKey.armor(),
    });
  }
  const generated = await generatePostQuantumMailKey(
    {
      userIDs: input.userIDs,
      passphrase: input.newPassphrase,
    },
    provider,
  );
  const generatedKey = await provider.readPrivateKey({
    armoredKey: generated.privateKey,
  });
  // The current key must certify its successor; expired historical keys remain available only for decryption.
  const [current, ...history] = certifiers;
  if (!current) throw new Error("The current mail key is missing.");
  let created = await generatedKey.signAllUsers([current]);
  for (const key of history.slice(0, MAIL_TRUST_MAX_PREVIOUS_KEYS))
    created = await created.signAllUsers([key]).catch(() => created);
  if (!isPostQuantumMailKey(created))
    throw new Error("The new mail key is not post-quantum.");
  if (!hasPostQuantumMailSignatures(created))
    throw new Error("The new mail key cannot produce post-quantum signatures.");
  return {
    publicKeyArmored: created.toPublic().armor(),
    privateKeyArmored: created.armor(),
    fingerprint: created.getFingerprint().toUpperCase(),
    previousKeys,
  };
}

export function mailKeyRotationRequest(
  vault: RotatableMailVault,
  stored: StoredMailVault,
  expectedEncryptedVaultB64: string,
): MailKeyRotationRequest {
  if (
    vault.vaultVersion !== MAIL_PQ_SIGNED_VAULT_VERSION ||
    stored.vaultVersion !== MAIL_PQ_SIGNED_VAULT_VERSION
  )
    throw new Error("Upgrade the mail vault before activating its key.");
  if (!stored.wrappedSecret)
    throw new Error("The rotated mail vault has no sealed secret.");
  return {
    publicKeyArmored: vault.publicKeyArmored,
    fingerprint: vault.publicKeyFingerprint,
    createdAt: vault.createdAt,
    vaultVersion: vault.vaultVersion,
    encryptedVaultB64: stored.encryptedVaultB64,
    kdf: stored.kdf,
    kdfParams: stored.kdfParams,
    wrappedSecret: stored.wrappedSecret,
    wrapAlgorithm: MAIL_PQ_VAULT_WRAP_ALGORITHM,
    expectedEncryptedVaultB64,
  };
}

/** A rotation keeps historical decryption keys and replaces only the vault that was opened. */
export async function rotateMailVaultKey<
  Vault extends RotatableMailVault,
>(input: {
  opened: OpenedMailVault<Vault>;
  isCurrent: () => boolean;
  generateSecret: () => string;
  sealSecret: (secret: string) => Promise<string | null>;
  rekey: (input: {
    vault: Vault;
    passphrase: string;
    newPassphrase: string;
  }) => Promise<RekeyedMailKeys>;
  seal: (vault: Vault, passphrase: string) => Promise<SealedMailVault>;
  submit: (request: MailKeyRotationRequest) => Promise<unknown>;
}): Promise<OpenedMailVault<Vault>> {
  const assertCurrent = () => {
    if (!input.isCurrent()) throw new Error("Mail encryption session changed.");
  };
  const { opened } = input;
  const vaultVersion = MAIL_PQ_SIGNED_VAULT_VERSION;
  if (vaultVersion < opened.vault.vaultVersion)
    throw new Error("Mail encryption cannot downgrade its key generation.");
  assertCurrent();
  const secret = input.generateSecret();
  const wrappedSecret = await input.sealSecret(secret);
  assertCurrent();
  if (!wrappedSecret)
    throw new Error("Your account encryption key is not unlocked.");
  const key = await input.rekey({
    vault: opened.vault,
    passphrase: opened.passphrase,
    newPassphrase: secret,
  });
  assertCurrent();
  const vault: Vault = {
    ...opened.vault,
    publicKeyArmored: key.publicKeyArmored,
    publicKeyFingerprint: key.fingerprint,
    encryptedPrivateKeyArmored: key.privateKeyArmored,
    previousKeys: key.previousKeys,
    vaultVersion,
    createdAt: new Date().toISOString(),
  };
  const sealed = await input.seal(vault, secret);
  assertCurrent();
  const stored: StoredMailVault = {
    ...sealed,
    vaultVersion,
    wrappedSecret,
    wrapAlgorithm: MAIL_PQ_VAULT_WRAP_ALGORITHM,
  };
  await input.submit(
    mailKeyRotationRequest(vault, stored, opened.stored.encryptedVaultB64),
  );
  assertCurrent();
  return { vault, passphrase: secret, stored };
}

/** Writes a vault change over the vault it read; on a conflict it reopens the stored vault and applies the change again. */
export async function updateMailVault<Vault extends RotatableMailVault>(input: {
  opened: OpenedMailVault<Vault>;
  update: (vault: Vault) => Vault;
  seal: (vault: Vault, passphrase: string) => Promise<SealedMailVault>;
  write: (
    request: SealedMailVault & {
      vaultVersion: number;
      expectedEncryptedVaultB64: string;
    },
  ) => Promise<unknown>;
  reopen: () => Promise<OpenedMailVault<Vault>>;
  isConflict: (error: unknown) => boolean;
  isCurrent: () => boolean;
}): Promise<OpenedMailVault<Vault>> {
  let base = input.opened;
  for (let attempt = 0; ; attempt += 1) {
    if (!input.isCurrent()) throw new Error("Mail encryption session changed.");
    const vault = input.update(base.vault);
    const sealed = await input.seal(vault, base.passphrase);
    if (!input.isCurrent()) throw new Error("Mail encryption session changed.");
    try {
      await input.write({
        ...sealed,
        vaultVersion: vault.vaultVersion,
        expectedEncryptedVaultB64: base.stored.encryptedVaultB64,
      });
      if (!input.isCurrent())
        throw new Error("Mail encryption session changed.");
      return {
        vault,
        passphrase: base.passphrase,
        stored: { ...base.stored, ...sealed, vaultVersion: vault.vaultVersion },
      };
    } catch (error) {
      if (attempt >= 2 || !input.isConflict(error)) throw error;
      base = await input.reopen();
    }
  }
}
