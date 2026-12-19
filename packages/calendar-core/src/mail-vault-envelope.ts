import {
  MAIL_PQ_VAULT_VERSION,
  type MailVaultPreviousKey,
} from "./mail-key-rotation";
import type { MailVaultKdfParams } from "./mail-types";

export type LabelDef = {
  id: string;
  name: string;
  color: string;
};

export type UserKeyVault = {
  userId: string;
  email: string;
  publicKeyArmored: string;
  publicKeyFingerprint: string;
  /** Armored PGP private key, itself protected by the original passphrase. */
  encryptedPrivateKeyArmored: string;
  kdf: string;
  kdfParams: MailVaultKdfParams;
  vaultVersion: number;
  createdAt: string;
  /** User-defined mail labels — synced across web and native via the vault backup. */
  labels?: LabelDef[];
  /** Earlier mail keys, kept so mail sealed to them stays readable. */
  previousKeys?: MailVaultPreviousKey[];
};

/** Version 2 envelopes hold version 2 vaults, which apps that only read version 1 refuse instead of half-loading. */
export type VaultEnvelope = {
  version: 1 | 2;
  algorithm: "AES-GCM-256";
  ivB64: string;
  ciphertextB64: string;
};

function isUserKeyVault(value: unknown): value is UserKeyVault {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.userId === "string" &&
    typeof record.email === "string" &&
    typeof record.publicKeyArmored === "string" &&
    typeof record.publicKeyFingerprint === "string" &&
    typeof record.encryptedPrivateKeyArmored === "string" &&
    typeof record.kdfParams === "object" &&
    record.kdfParams !== null &&
    typeof record.vaultVersion === "number" &&
    (record.previousKeys === undefined ||
      (Array.isArray(record.previousKeys) &&
        record.previousKeys.every(isPreviousKey)))
  );
}

function isPreviousKey(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.publicKeyFingerprint === "string" &&
    typeof record.privateKeyArmored === "string"
  );
}

export function parseUserKeyVault(
  raw: string,
  envelope: VaultEnvelope,
): UserKeyVault {
  const parsed: unknown = JSON.parse(raw);
  if (
    !isUserKeyVault(parsed) ||
    parsed.vaultVersion >= MAIL_PQ_VAULT_VERSION !== (envelope.version === 2)
  ) {
    throw new Error("Invalid mail vault content");
  }
  return parsed;
}

export function buildVaultEnvelope(
  vaultVersion: number,
  ivB64: string,
  ciphertextB64: string,
): VaultEnvelope {
  return {
    version: vaultVersion >= MAIL_PQ_VAULT_VERSION ? 2 : 1,
    algorithm: "AES-GCM-256",
    ivB64,
    ciphertextB64,
  };
}
