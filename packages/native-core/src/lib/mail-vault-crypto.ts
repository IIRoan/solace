import { argon2idAsync as nobleArgon2idAsync } from "@noble/hashes/argon2.js";
import * as ExpoCrypto from "expo-crypto";
import { createLogger } from "@workspace/logger";
import { loadQuickCrypto } from "./load-quick-crypto";
import { quickArgon2id } from "./quick-argon2id";
import { buildVaultEnvelope, parseUserKeyVault, type VaultEnvelope, type UserKeyVault } from "@workspace/calendar-core/mail-vault-envelope";
import type { MailVaultKdfParams } from "@workspace/calendar-core";
import { mailVaultKdfParamsSchema } from "@workspace/calendar-core/mail-vault-kdf";
import {
  AES_GCM_KEY_BYTES,
  ARGON2ID_DEFAULTS,
  CRYPTO_POLICY,
} from "@workspace/calendar-core/crypto-policy";

const log = createLogger("native:vault-crypto");

export type { LabelDef, UserKeyVault } from "@workspace/calendar-core/mail-vault-envelope";

function parseVaultEnvelope(raw: string): VaultEnvelope {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("Invalid mail vault envelope");
  }
  const record = parsed as Record<string, unknown>;
  const version = record.version;
  if (version !== 1 && version !== 2) {
    throw new Error(`Unsupported vault envelope version: ${String(version)}`);
  }
  if (record.algorithm !== "AES-GCM-256") {
    throw new Error(`Unsupported vault algorithm: ${String(record.algorithm)}`);
  }
  const { ivB64, ciphertextB64 } = record;
  if (typeof ivB64 !== "string" || typeof ciphertextB64 !== "string") {
    throw new Error("Invalid mail vault envelope");
  }
  return { version, algorithm: "AES-GCM-256", ivB64, ciphertextB64 };
}

// Binary helpers (avoid Buffer.from where possible for Hermes compat)

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function encodeUtf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

function asArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes as Uint8Array<ArrayBuffer>;
}

function fillRandomBytes(bytes: Uint8Array): Uint8Array {
  const view = asArrayBufferView(bytes);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(view);
    return bytes;
  }
  ExpoCrypto.getRandomValues(view);
  return bytes;
}

export function hasNativeArgon2(): boolean {
  const quickCrypto = loadQuickCrypto();
  return (
    typeof quickCrypto?.argon2 === "function" ||
    typeof quickCrypto?.argon2Sync === "function"
  );
}

// Key derivation — native Argon2id when linked, noble otherwise

/** Derives a 32-byte AES-GCM key with argon2id, byte-identical to the web vault-crypto module. */
async function deriveVaultKeyBytes(
  passphrase: string,
  kdfParams: MailVaultKdfParams,
): Promise<Uint8Array> {
  const params = mailVaultKdfParamsSchema.parse(kdfParams);
  log.debug(
    "[vault-crypto] deriveVaultKeyBytes: starting argon2id derivation",
    {
      memoryKiB: params.memoryKiB,
      iterations: params.iterations,
      parallelism: params.parallelism,
      saltLength: params.saltB64.length,
      native: hasNativeArgon2(),
    },
  );

  const passwordBytes = encodeUtf8(passphrase);
  const saltBytes = base64ToBytes(params.saltB64);
  const native = await quickArgon2id(passwordBytes, saltBytes, {
    memoryKiB: params.memoryKiB,
    passes: params.iterations,
    parallelism: params.parallelism,
  }).catch(() => null);
  // Yield between JavaScript KDF slices so background migration also stays responsive without the native bridge.
  const derived =
    native?.length === AES_GCM_KEY_BYTES
      ? native
      : await nobleArgon2idAsync(passwordBytes, saltBytes, {
          m: params.memoryKiB,
          t: params.iterations,
          p: params.parallelism,
          dkLen: AES_GCM_KEY_BYTES,
        });

  log.debug(
    "[vault-crypto] deriveVaultKeyBytes: argon2id derivation complete, dkLen=32",
  );
  return derived;
}

function requireSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error(
      "crypto.subtle is unavailable: rebuild the development client so react-native-quick-crypto is linked.",
    );
  }
  return subtle;
}

export async function aesGcmDecrypt(
  keyBytes: Uint8Array,
  ivBytes: Uint8Array,
  ciphertextWithTag: Uint8Array,
): Promise<string> {
  const subtle = requireSubtle();
  const key = await subtle.importKey(
    "raw",
    toArrayBuffer(keyBytes),
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );
  const plaintext = await subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(ivBytes),
      tagLength: CRYPTO_POLICY.aesGcm.tagBits,
    },
    key,
    toArrayBuffer(ciphertextWithTag),
  );
  return decodeUtf8(new Uint8Array(plaintext));
}

export async function aesGcmEncrypt(
  keyBytes: Uint8Array,
  ivBytes: Uint8Array,
  plaintextBytes: Uint8Array,
): Promise<Uint8Array> {
  const subtle = requireSubtle();
  const key = await subtle.importKey(
    "raw",
    toArrayBuffer(keyBytes),
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );
  const ciphertext = await subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(ivBytes),
      tagLength: CRYPTO_POLICY.aesGcm.tagBits,
    },
    key,
    toArrayBuffer(plaintextBytes),
  );
  return new Uint8Array(ciphertext);
}

/** Web's `unlockEncryptedMailVault`, reimplemented with pure-JS crypto that runs under Hermes. */
export async function unlockEncryptedMailVault(
  encryptedVaultB64: string,
  passphrase: string,
  kdfParams: MailVaultKdfParams,
): Promise<UserKeyVault> {
  log.debug("[vault-crypto] unlockEncryptedMailVault: starting", {
    kdf: "argon2id",
    vaultDataLength: encryptedVaultB64.length,
  });

  try {
    log.debug(
      "[vault-crypto] unlockEncryptedMailVault: parsed outer base64 envelope",
    );
    const envelope = parseVaultEnvelope(
      decodeUtf8(base64ToBytes(encryptedVaultB64)),
    );

    const keyBytes = await deriveVaultKeyBytes(passphrase, kdfParams);

    const ivBytes = base64ToBytes(envelope.ivB64);
    const ciphertextWithTag = base64ToBytes(envelope.ciphertextB64);

    log.debug("[vault-crypto] unlockEncryptedMailVault: decrypting AES-GCM", {
      ivLength: ivBytes.length,
      ciphertextLength: ciphertextWithTag.length,
    });

    const plaintextBinary = await aesGcmDecrypt(
      keyBytes,
      ivBytes,
      ciphertextWithTag,
    );
    const vault = parseUserKeyVault(plaintextBinary, envelope);

    log.debug(
      "[vault-crypto] unlockEncryptedMailVault: SUCCESS vaultVersion=%d",
      vault.vaultVersion,
    );
    return vault;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.debug("[vault-crypto] unlockEncryptedMailVault: FAILED");
    throw new Error(`Failed to decrypt mail vault: ${msg}`);
  }
}

/** Seals a vault with argon2id; byte-compatible with the web's `createEncryptedMailVault`. */
export async function createEncryptedMailVault(
  vault: UserKeyVault,
  passphrase: string,
  overrides?: Partial<MailVaultKdfParams>,
): Promise<{
  encryptedVaultB64: string;
  kdf: "argon2id";
  kdfParams: MailVaultKdfParams;
}> {
  const kdfParams: MailVaultKdfParams = {
    saltB64: overrides?.saltB64 ?? generateSalt(),
    memoryKiB: overrides?.memoryKiB ?? ARGON2ID_DEFAULTS.memoryKiB,
    iterations: overrides?.iterations ?? ARGON2ID_DEFAULTS.passes,
    parallelism: overrides?.parallelism ?? ARGON2ID_DEFAULTS.parallelism,
  };

  const keyBytes = await deriveVaultKeyBytes(passphrase, kdfParams);

  const ivBytes = fillRandomBytes(new Uint8Array(CRYPTO_POLICY.aesGcm.ivBytes));

  const persistedVault: UserKeyVault = { ...vault, kdf: "argon2id", kdfParams };
  const plaintextBytes = encodeUtf8(JSON.stringify(persistedVault));

  const ciphertextWithTag = await aesGcmEncrypt(
    keyBytes,
    ivBytes,
    plaintextBytes,
  );

  const envelope = buildVaultEnvelope(
    vault.vaultVersion,
    bytesToBase64(ivBytes),
    bytesToBase64(ciphertextWithTag),
  );

  const encryptedVaultB64 = bytesToBase64(encodeUtf8(JSON.stringify(envelope)));

  return { encryptedVaultB64, kdf: "argon2id", kdfParams };
}

function generateSalt(): string {
  return bytesToBase64(
    fillRandomBytes(new Uint8Array(CRYPTO_POLICY.mailVault.saltBytes)),
  );
}
