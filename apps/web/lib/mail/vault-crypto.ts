import {
  buildVaultEnvelope,
  parseUserKeyVault,
  type VaultEnvelope,
} from "@workspace/calendar-core/mail-vault-envelope";
import { mailVaultKdfParamsSchema } from "@workspace/calendar-core/mail-vault-kdf";
import {
  ARGON2ID_DEFAULTS,
  CRYPTO_POLICY,
} from "@workspace/calendar-core/crypto-policy";
import type {
  EncryptedMailVaultRecord,
  MailVaultKdfParams,
  UserKeyVault,
} from "./types";

function getCryptoRef(): Crypto {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Web Crypto is required for the mail vault.");
  }

  return globalThis.crypto;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === "function") {
    let binary = "";
    for (const byte of bytes) {
      binary += String.fromCharCode(byte);
    }
    return btoa(binary);
  }

  return Buffer.from(bytes).toString("base64");
}

function base64ToBytes(value: string): Uint8Array {
  if (typeof atob === "function") {
    const binary = atob(value);
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  }

  return Uint8Array.from(Buffer.from(value, "base64"));
}

function encodeUtf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function decodeUtf8(value: Uint8Array): string {
  return new TextDecoder().decode(value);
}

function toBufferSource(value: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(value.byteLength);
  new Uint8Array(buffer).set(value);
  return buffer;
}

async function deriveVaultKey(
  passphrase: string,
  kdfParams: MailVaultKdfParams,
  onDerivedKey?: (key: CryptoKey) => void,
): Promise<CryptoKey> {
  const params = mailVaultKdfParamsSchema.parse(kdfParams);
  let keyBytes: Uint8Array;

  if (typeof Worker !== "undefined") {
    const { mailCryptoWorkerClient } = await import("./worker-client");
    const { keyB64 } = await mailCryptoWorkerClient.deriveVaultKey({
      password: passphrase,
      kdfParams: params,
    });
    keyBytes = base64ToBytes(keyB64);
  } else {
    const { deriveVaultKeyBytes } = await import("./vault-kdf");
    keyBytes = await deriveVaultKeyBytes(passphrase, params);
  }

  const key = await getCryptoRef().subtle.importKey(
    "raw",
    toBufferSource(keyBytes),
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
  onDerivedKey?.(key);
  return key;
}

function createKdfParams(
  overrides?: Partial<MailVaultKdfParams>,
): MailVaultKdfParams {
  const cryptoRef = getCryptoRef();
  const salt = new Uint8Array(CRYPTO_POLICY.mailVault.saltBytes);
  cryptoRef.getRandomValues(salt);

  return {
    saltB64: overrides?.saltB64 || bytesToBase64(salt),
    memoryKiB: overrides?.memoryKiB ?? ARGON2ID_DEFAULTS.memoryKiB,
    iterations: overrides?.iterations ?? ARGON2ID_DEFAULTS.passes,
    parallelism: overrides?.parallelism ?? ARGON2ID_DEFAULTS.parallelism,
  };
}

export async function createEncryptedMailVault(
  vault: UserKeyVault,
  passphrase: string,
  overrides?: Partial<MailVaultKdfParams>,
): Promise<EncryptedMailVaultRecord> {
  const cryptoRef = getCryptoRef();
  const kdfParams = createKdfParams(overrides);
  const persistedVault: UserKeyVault = {
    ...vault,
    kdf: "argon2id",
    kdfParams,
  };
  const key = await deriveVaultKey(passphrase, kdfParams);
  const iv = new Uint8Array(CRYPTO_POLICY.aesGcm.ivBytes);
  cryptoRef.getRandomValues(iv);
  const ciphertext = await cryptoRef.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    toBufferSource(encodeUtf8(JSON.stringify(persistedVault))),
  );
  const envelope = buildVaultEnvelope(
    vault.vaultVersion,
    bytesToBase64(iv),
    bytesToBase64(new Uint8Array(ciphertext)),
  );

  return {
    encryptedVaultB64: bytesToBase64(encodeUtf8(JSON.stringify(envelope))),
    kdf: "argon2id",
    kdfParams,
  };
}

function isVaultEnvelope(value: unknown): value is VaultEnvelope {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    (record.version === 1 || record.version === 2) &&
    record.algorithm === "AES-GCM-256" &&
    typeof record.ivB64 === "string" &&
    typeof record.ciphertextB64 === "string"
  );
}

function parseVaultEnvelope(raw: string): VaultEnvelope {
  const parsed: unknown = JSON.parse(raw);
  if (!isVaultEnvelope(parsed)) {
    throw new Error("Invalid mail vault envelope");
  }
  return parsed;
}

/** Unlock with a locally cached AES key, skipping the argon2id pass. */
export async function unlockEncryptedMailVaultWithDerivedKey(
  encryptedVaultB64: string,
  key: CryptoKey,
): Promise<UserKeyVault> {
  try {
    const cryptoRef = getCryptoRef();
    const envelope = parseVaultEnvelope(
      decodeUtf8(base64ToBytes(encryptedVaultB64)),
    );

    const plaintext = await cryptoRef.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toBufferSource(base64ToBytes(envelope.ivB64)),
      },
      key,
      toBufferSource(base64ToBytes(envelope.ciphertextB64)),
    );

    return parseUserKeyVault(decodeUtf8(new Uint8Array(plaintext)), envelope);
  } catch {
    throw new Error("Failed to decrypt mail vault with derived key");
  }
}

export async function unlockEncryptedMailVault(
  encryptedVaultB64: string,
  passphrase: string,
  kdfParams: MailVaultKdfParams,
  onDerivedKey?: (key: CryptoKey) => void,
): Promise<UserKeyVault> {
  try {
    const cryptoRef = getCryptoRef();
    const envelope = parseVaultEnvelope(
      decodeUtf8(base64ToBytes(encryptedVaultB64)),
    );
    const key = await deriveVaultKey(passphrase, kdfParams);
    const plaintext = await cryptoRef.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toBufferSource(base64ToBytes(envelope.ivB64)),
      },
      key,
      toBufferSource(base64ToBytes(envelope.ciphertextB64)),
    );

    const vault = parseUserKeyVault(
      decodeUtf8(new Uint8Array(plaintext)),
      envelope,
    );
    onDerivedKey?.(key);
    return vault;
  } catch {
    throw new Error("Failed to decrypt mail vault");
  }
}
