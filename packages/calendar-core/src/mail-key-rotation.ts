import type { MailVaultKdfParams } from "./mail-types";
import { CRYPTO_POLICY } from "./crypto-policy";

/** Vault version 2 holds a post-quantum current key and every earlier key, all under a fresh vault secret. */
export const MAIL_PQ_VAULT_VERSION = 2;
/** Version 3 adds ML-DSA-65+Ed25519 signatures without changing the account-root generation. */
export const MAIL_PQ_SIGNED_VAULT_VERSION = 3;

/** A version 2 vault secret is sealed under the version 2 account key, never the account key it replaced. */
export const MAIL_PQ_VAULT_WRAP_ALGORITHM = "e2ee-account-key-v2";
/** RFC 9980 ML-KEM-768+X25519, the same codepoint in every OpenPGP implementation. */
const ML_KEM_768_X25519 = CRYPTO_POLICY.openPgp.mlKem768X25519;
/** The vault secret is 256 random bits, so key stretching would only slow every unlock. */
export const MAIL_VAULT_KEY_S2K_CONFIG = { s2kIterationCountByte: 0 } as const;
/** Historical version 2 vaults used an Ed25519 signing primary. */
const ED25519 = CRYPTO_POLICY.openPgp.ed25519;
const ML_DSA_65_ED25519 = CRYPTO_POLICY.openPgp.mlDsa65Ed25519;

export type MailVaultPreviousKey = {
  publicKeyFingerprint: string;
  /** Protected by the vault's current secret, never by the secret it had before. */
  privateKeyArmored: string;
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

type KeyWithAlgorithm = { keyPacket: { algorithm: number } };
export type MailKeyShape = {
  keyPacket: { algorithm: number; version: number };
  subkeys: KeyWithAlgorithm[];
};

export const CURRENT_MAIL_KEY_REQUIRED =
  "Signing and sending require a current mail key.";

export function supportsPostQuantumMailKeys(provider: {
  enums: { publicKey: object };
}): boolean {
  return Object.values(provider.enums.publicKey).includes(ML_KEM_768_X25519);
}

export function assertMailSetupKey(accountKeyVersion: number): void {
  if (accountKeyVersion !== 2)
    throw new Error("Mailbox setup requires the current account key.");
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
  if (!Object.values(provider.enums.publicKey).includes(ML_DSA_65_ED25519))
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

/** Retry conflicting label writes against the latest vault to preserve its keys and history. */
export async function updateMailVault<
  Vault extends { vaultVersion: number },
>(input: {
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
    if (base.stored.vaultVersion !== MAIL_PQ_SIGNED_VAULT_VERSION)
      throw new Error("Saving changes requires the current mail vault.");
    assertMailVaultGeneration(base.stored.vaultVersion, base.vault);
    const vault = input.update(base.vault);
    assertMailVaultGeneration(base.stored.vaultVersion, vault);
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
