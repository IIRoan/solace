import type { CryptoProvider } from "./crypto-provider";
import { hkdfSha256 } from "./hkdf";
import {
  assertRecoverySecret,
  formatRecoveryKey,
  generateRecoverySecret,
  parseRecoveryKey,
} from "./recovery-kit";
import * as z from "@workspace/calendar-core/zod";
import {
  AES_GCM_ALGORITHM,
  AES_GCM_KEY_BYTES,
  ARGON2ID_DEFAULTS,
  CRYPTO_POLICY,
} from "@workspace/calendar-core/crypto-policy";
import {
  getAccountKeyVersion,
  getLegacyAccountKeys,
  registerAccountKeyRing,
} from "./account-key-ring";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const RSA_WRAP_ALGORITHM: RsaHashedKeyGenParams = {
  name: "RSA-OAEP",
  modulusLength: 4096,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: "SHA-256",
};

const PBKDF2_ALGORITHM = { name: "PBKDF2" } as const;
const HMAC_ALGORITHM = {
  name: "HMAC",
  hash: CRYPTO_POLICY.hmac.hash,
  length: CRYPTO_POLICY.hmac.keyBits,
} as const;

const GCM_IV_BYTES = CRYPTO_POLICY.aesGcm.ivBytes;
const MAX_BLIND_INDEX_TOKENS = 24;
const PASSWORD_SALT_BYTES = CRYPTO_POLICY.passwordEnvelope.saltBytes;

export const PASSWORD_KDF_ALGORITHM = "PBKDF2-SHA-256";
export const PASSWORD_ARGON2ID_ALGORITHM = "Argon2id";
/** RFC 9106's second recommended option, the same as the mail vault. */
export const PASSWORD_ARGON2ID_PARAMS = ARGON2ID_DEFAULTS;
export const PASSWORD_WRAP_ALGORITHM = "AES-GCM-256";
/** Mirrors `apps/backend/src/auth/password.rs`; changing any of these locks every account out. */
const AUTH_KEY_PREFIX = "solace-ak1:";
const AUTH_KEY_SALT_PREFIX = "solace-auth-key-v1:";
const AUTH_KEY_ITERATIONS = 600000;
/** Fixed on the client, so a server cannot steer the wrapping key onto the auth key it receives. */
const RECOVERY_WRAP_INFO = CRYPTO_POLICY.recovery.wrapInfo;
const RECOVERY_AUTH_INFO = CRYPTO_POLICY.recovery.authInfo;
const RECOVERY_AUTH_KEY_PREFIX = CRYPTO_POLICY.recovery.authKeyPrefix;

// ---------------------------------------------------------------------------
// Payload types
// ---------------------------------------------------------------------------

export interface EncryptedJsonPayload {
  version: number;
  algorithm: "AES-GCM";
  iv: string;
  ciphertext: string;
}

export interface EncryptedBinaryPayload {
  version: number;
  algorithm: "AES-GCM";
  iv: string;
  ciphertext: string;
}

export interface PasswordEnvelopePayload {
  kdfAlgorithm: string;
  kdfSalt: string;
  kdfIterations: number;
  kdfMemoryKiB?: number;
  kdfParallelism?: number;
  wrappedAccountKey: string;
  wrappedSearchKey: string;
  wrapAlgorithm: string;
  keyVersion: number;
}

export interface RecoveryEnvelopePayload {
  wrappedAccountKey: string;
  wrappedSearchKey: string;
  keyVersion: number;
}

type WrapAadPrefix = "" | "recovery-";

export type PasswordEnvelopeInput = Pick<
  PasswordEnvelopePayload,
  | "kdfSalt"
  | "kdfIterations"
  | "wrappedAccountKey"
  | "wrappedSearchKey"
  | "keyVersion"
> & {
  kdfAlgorithm?: string;
  kdfMemoryKiB?: number | null;
  kdfParallelism?: number | null;
};

export interface Argon2idParams {
  memoryKiB: number;
  passes: number;
  parallelism: number;
}

/** Returns the 32-byte Argon2id output for the password bytes. */
export type Argon2idDerive = (
  password: Uint8Array,
  salt: Uint8Array,
  params: Argon2idParams,
) => Promise<Uint8Array>;

type EnvelopeKdf = Pick<
  PasswordEnvelopeInput,
  | "kdfAlgorithm"
  | "kdfSalt"
  | "kdfIterations"
  | "kdfMemoryKiB"
  | "kdfParallelism"
>;

// ---------------------------------------------------------------------------
// Encoding helpers (platform-agnostic, no crypto needed)
// ---------------------------------------------------------------------------

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, offset + chunkSize),
    );
  }

  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

let platformBase64Decoder: ((base64: string) => ArrayBuffer) | null = null;

/** Hermes decodes base64 one character at a time, so native apps hand in a native decoder for megabytes of ciphertext. */
export function setBase64Decoder(decode: ((base64: string) => ArrayBuffer) | null): void {
  platformBase64Decoder = decode;
}

export function base64UrlToArrayBuffer(value: string): ArrayBuffer {
  const padded = value
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  if (platformBase64Decoder) return platformBase64Decoder(padded);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes.buffer;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Mirrors `apps/backend/src/e2ee/service.rs`; anything else came from a server we must not trust. */
const MIN_PASSWORD_KDF_ITERATIONS =
  CRYPTO_POLICY.passwordEnvelope.pbkdf2MinIterations;
const MAX_PASSWORD_KDF_ITERATIONS =
  CRYPTO_POLICY.passwordEnvelope.pbkdf2MaxIterations;
const passwordBounds = CRYPTO_POLICY.passwordEnvelope.argon2id;
const ARGON2ID_BOUNDS = {
  memoryKiB: [passwordBounds.minMemoryKiB, passwordBounds.maxMemoryKiB],
  passes: [passwordBounds.minPasses, passwordBounds.maxPasses],
  parallelism: [passwordBounds.minParallelism, passwordBounds.maxParallelism],
} as const;

function isIntegerIn(
  value: number | null | undefined,
  [min, max]: readonly [number, number],
): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

/** Validated KDF of an envelope: a hostile server can neither pick weak parameters nor exhaust the device's memory. */
function envelopeKdfParameters(envelope: EnvelopeKdf): Argon2idParams | null {
  if (
    base64UrlToArrayBuffer(envelope.kdfSalt).byteLength !== PASSWORD_SALT_BYTES
  ) {
    throw new Error("Password envelope has an invalid KDF salt.");
  }
  const algorithm = envelope.kdfAlgorithm ?? PASSWORD_KDF_ALGORITHM;
  if (algorithm === PASSWORD_KDF_ALGORITHM) {
    if (
      !isIntegerIn(envelope.kdfIterations, [
        MIN_PASSWORD_KDF_ITERATIONS,
        MAX_PASSWORD_KDF_ITERATIONS,
      ])
    ) {
      throw new Error("Password envelope has invalid KDF iterations.");
    }
    return null;
  }
  if (algorithm !== PASSWORD_ARGON2ID_ALGORITHM) {
    throw new Error("Password envelope has an unsupported KDF.");
  }
  const {
    kdfMemoryKiB: memoryKiB,
    kdfIterations: passes,
    kdfParallelism: parallelism,
  } = envelope;
  if (
    !isIntegerIn(memoryKiB, ARGON2ID_BOUNDS.memoryKiB) ||
    !isIntegerIn(passes, ARGON2ID_BOUNDS.passes) ||
    !isIntegerIn(parallelism, ARGON2ID_BOUNDS.parallelism)
  ) {
    throw new Error("Password envelope has invalid KDF parameters.");
  }
  return { memoryKiB, passes, parallelism };
}

/** Wire shape of a wrapped key envelope; `version` defaults to 1 when the sender omits it. */
function isEncryptedPayloadFields(value: unknown): value is {
  version?: number;
  algorithm: "AES-GCM";
  iv: string;
  ciphertext: string;
} {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    record.algorithm === "AES-GCM" &&
    typeof record.iv === "string" &&
    typeof record.ciphertext === "string"
  );
}

function parseEncryptedBinaryPayload(value: string): EncryptedBinaryPayload {
  const parsed: unknown = JSON.parse(value);

  if (!isEncryptedPayloadFields(parsed)) {
    throw new Error("Invalid encrypted key payload");
  }

  return {
    version: parsed.version ?? 1,
    algorithm: "AES-GCM",
    iv: parsed.iv,
    ciphertext: parsed.ciphertext,
  };
}

function normalizeBlindIndexText(value: string): string[] {
  const normalized = value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!normalized) {
    return [];
  }

  return Array.from(
    new Set(
      normalized
        .split(" ")
        .map((token) => token.trim())
        .filter((token) => token.length >= 2),
    ),
  ).slice(0, MAX_BLIND_INDEX_TOKENS);
}

// ---------------------------------------------------------------------------
// E2eeModule interface
// ---------------------------------------------------------------------------

export interface E2eeModule {
  generateWrappingKeyPair(): Promise<CryptoKeyPair>;
  generateDeviceWrappingKey(): Promise<CryptoKey>;
  migrateAccountKey(accountKey: CryptoKey): Promise<CryptoKey>;
  exportWrappingPublicKey(publicKey: CryptoKey): Promise<string>;
  generateAccountKey(): Promise<CryptoKey>;
  generateBlindIndexKey(): Promise<CryptoKey>;
  wrapSymmetricKey(key: CryptoKey, publicKey: CryptoKey): Promise<string>;
  unwrapAccountKey(
    wrappedKey: string,
    privateKey: CryptoKey,
  ): Promise<CryptoKey>;
  unwrapBlindIndexKey(
    wrappedKey: string,
    privateKey: CryptoKey,
  ): Promise<CryptoKey>;
  encryptJsonPayload(
    key: CryptoKey,
    payload: unknown,
    aad?: string,
  ): Promise<EncryptedJsonPayload>;
  decryptJsonPayload<T>(
    key: CryptoKey,
    payload: EncryptedJsonPayload,
    aad?: string,
  ): Promise<T>;
  /** Fresh random bytes for a key shared outside the account keyring, such as a shared list's key, sized by the crypto policy. */
  generateSharedKey(): Uint8Array;
  /** Such a key as a non-extractable AES-GCM key; any other size is refused. */
  importSharedKey(raw: Uint8Array): Promise<CryptoKey>;
  createBlindIndexTokens(
    blindIndexKey: CryptoKey,
    value: string,
  ): Promise<string[]>;
  createPasswordEnvelope(
    accountKey: CryptoKey,
    blindIndexKey: CryptoKey,
    password: string,
    keyVersion?: number,
  ): Promise<PasswordEnvelopePayload>;
  unwrapPasswordEnvelope(
    password: string,
    envelope: PasswordEnvelopeInput,
  ): Promise<{ accountKey: CryptoKey; blindIndexKey: CryptoKey }>;
  generatePasswordSalt(): string;
  generateDeviceId(): string;
  /** What clients send instead of the password: unlike the envelope's random salt, this one is the email, so the server never sees the password or the envelope key. */
  deriveAuthKey(password: string, email: string): Promise<string>;
  /** A fresh recovery secret and the formatted key the user saves. */
  generateRecoveryKey(): Promise<{ secret: Uint8Array; recoveryKey: string }>;
  /** The secret of a typed recovery key, or null on a typo. */
  parseRecoveryKey(value: string): Promise<Uint8Array | null>;
  /** What proves the recovery key to the server; a different HKDF output than the wrapping key, so the server cannot open the envelope. */
  deriveRecoveryAuthKey(secret: Uint8Array): Promise<string>;
  createRecoveryEnvelope(
    accountKey: CryptoKey,
    blindIndexKey: CryptoKey,
    secret: Uint8Array,
    keyVersion?: number,
  ): Promise<RecoveryEnvelopePayload>;
  unwrapRecoveryEnvelope(
    secret: Uint8Array,
    envelope: RecoveryEnvelopePayload,
  ): Promise<{ accountKey: CryptoKey; blindIndexKey: CryptoKey }>;
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createE2eeModule(
  crypto: CryptoProvider,
  kdf: { argon2id?: Argon2idDerive } = {},
): E2eeModule {
  // -- internal encrypt / decrypt helpers -----------------------------------

  async function encryptBytes(
    key: CryptoKey,
    payload: BufferSource,
    additionalData?: string,
  ): Promise<EncryptedBinaryPayload> {
    const iv = crypto.getRandomValues(new Uint8Array(GCM_IV_BYTES));
    const ciphertext = await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        ...(additionalData
          ? { additionalData: textEncoder.encode(additionalData) }
          : {}),
      },
      key,
      payload,
    );

    return {
      version: 1,
      algorithm: "AES-GCM",
      iv: bytesToBase64Url(iv),
      ciphertext: bytesToBase64Url(new Uint8Array(ciphertext)),
    };
  }

  async function decryptBytes(
    key: CryptoKey,
    payload: EncryptedBinaryPayload,
    additionalData?: string,
  ): Promise<ArrayBuffer> {
    return crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: base64UrlToArrayBuffer(payload.iv),
        ...(additionalData
          ? { additionalData: textEncoder.encode(additionalData) }
          : {}),
      },
      key,
      base64UrlToArrayBuffer(payload.ciphertext),
    );
  }

  const keyRingSchema = z.strictObject({
    version: z.literal(2),
    accountKey: z.string().min(1).max(64),
    previous: z.array(z.string().min(1).max(64)).max(1),
  });

  async function encodeAccountKey(key: CryptoKey): Promise<ArrayBuffer> {
    const raw = await crypto.subtle.exportKey("raw", key);
    if (getAccountKeyVersion(key) < 2) return raw;
    const previous = await Promise.all(
      getLegacyAccountKeys(key).map(async (old) =>
        bytesToBase64Url(
          new Uint8Array(await crypto.subtle.exportKey("raw", old)),
        ),
      ),
    );
    return textEncoder.encode(
      JSON.stringify({
        version: 2,
        accountKey: bytesToBase64Url(new Uint8Array(raw)),
        previous,
      }),
    ).buffer;
  }

  async function importAccountKey(raw: ArrayBuffer): Promise<CryptoKey> {
    if (raw.byteLength === 32)
      return crypto.subtle.importKey("raw", raw, AES_GCM_ALGORITHM, true, [
        "encrypt",
        "decrypt",
      ]);
    const parsed: unknown = JSON.parse(textDecoder.decode(raw));
    const ring = keyRingSchema.parse(parsed);
    const importOne = async (value: string) => {
      const bytes = base64UrlToArrayBuffer(value);
      if (bytes.byteLength !== 32)
        throw new Error("Invalid account key length.");
      return crypto.subtle.importKey("raw", bytes, AES_GCM_ALGORITHM, true, [
        "encrypt",
        "decrypt",
      ]);
    };
    const accountKey = await importOne(ring.accountKey);
    registerAccountKeyRing(
      accountKey,
      await Promise.all(ring.previous.map(importOne)),
    );
    return accountKey;
  }

  async function generateDeviceWrappingKey(): Promise<CryptoKey> {
    return crypto.subtle.generateKey(AES_GCM_ALGORITHM, false, [
      "encrypt",
      "decrypt",
    ]);
  }

  async function migrateAccountKey(accountKey: CryptoKey): Promise<CryptoKey> {
    if (getAccountKeyVersion(accountKey) >= 2) return accountKey;
    const next = await generateAccountKey();
    registerAccountKeyRing(next, [accountKey]);
    return next;
  }

  // -- public API -----------------------------------------------------------

  async function generateWrappingKeyPair(): Promise<CryptoKeyPair> {
    // The provider interface types only the single-key case; RSA key generation returns a pair.
    return (await crypto.subtle.generateKey(RSA_WRAP_ALGORITHM, false, [
      "wrapKey",
      "unwrapKey",
    ])) as unknown as CryptoKeyPair;
  }

  async function exportWrappingPublicKey(
    publicKey: CryptoKey,
  ): Promise<string> {
    const spki = await crypto.subtle.exportKey("spki", publicKey);
    return bytesToBase64Url(new Uint8Array(spki));
  }

  async function generateAccountKey(): Promise<CryptoKey> {
    return crypto.subtle.generateKey(AES_GCM_ALGORITHM, true, [
      "encrypt",
      "decrypt",
    ]);
  }

  async function generateBlindIndexKey(): Promise<CryptoKey> {
    return crypto.subtle.generateKey(HMAC_ALGORITHM, true, ["sign"]);
  }

  async function wrapSymmetricKey(
    key: CryptoKey,
    publicKey: CryptoKey,
  ): Promise<string> {
    if (publicKey.algorithm.name === "AES-GCM") {
      const account = key.algorithm.name === "AES-GCM";
      const raw = account
        ? await encodeAccountKey(key)
        : await crypto.subtle.exportKey("raw", key);
      return JSON.stringify(
        await encryptBytes(
          publicKey,
          raw,
          account ? "device-account-key:v2" : "device-search-key:v2",
        ),
      );
    }
    if (getAccountKeyVersion(key) >= 2) {
      throw new Error(
        "Version 2 account keys require local AES device wrapping.",
      );
    }
    const wrapped = await crypto.subtle.wrapKey("raw", key, publicKey, {
      name: "RSA-OAEP",
    });
    return bytesToBase64Url(new Uint8Array(wrapped));
  }

  function generatePasswordSalt(): string {
    return bytesToBase64Url(
      crypto.getRandomValues(new Uint8Array(PASSWORD_SALT_BYTES)),
    );
  }

  async function derivePasswordWrappingKey(
    password: string,
    envelope: EnvelopeKdf,
  ): Promise<CryptoKey> {
    const argon2idParams = envelopeKdfParameters(envelope);
    const passwordBytes = textEncoder.encode(password.normalize("NFKC"));
    const salt = base64UrlToArrayBuffer(envelope.kdfSalt);
    if (argon2idParams) {
      if (!kdf.argon2id) {
        throw new Error("Argon2id is not available on this device.");
      }
      const raw = await kdf.argon2id(
        passwordBytes,
        new Uint8Array(salt),
        argon2idParams,
      );
      return crypto.subtle.importKey(
        "raw",
        new Uint8Array(raw),
        AES_GCM_ALGORITHM,
        false,
        ["encrypt", "decrypt"],
      );
    }
    const passwordKey = await crypto.subtle.importKey(
      "raw",
      passwordBytes,
      PBKDF2_ALGORITHM,
      false,
      ["deriveKey"],
    );

    return crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt,
        iterations: envelope.kdfIterations,
        hash: "SHA-256",
      },
      passwordKey,
      AES_GCM_ALGORITHM,
      false,
      ["encrypt", "decrypt"],
    );
  }

  async function createPasswordEnvelope(
    accountKey: CryptoKey,
    blindIndexKey: CryptoKey,
    password: string,
    keyVersion: number = getAccountKeyVersion(accountKey),
  ): Promise<PasswordEnvelopePayload> {
    const kdfParameters = {
      kdfAlgorithm: PASSWORD_ARGON2ID_ALGORITHM,
      kdfSalt: generatePasswordSalt(),
      kdfIterations: PASSWORD_ARGON2ID_PARAMS.passes,
      kdfMemoryKiB: PASSWORD_ARGON2ID_PARAMS.memoryKiB,
      kdfParallelism: PASSWORD_ARGON2ID_PARAMS.parallelism,
    };
    const wrappingKey = await derivePasswordWrappingKey(
      password,
      kdfParameters,
    );
    return {
      ...kdfParameters,
      ...(await sealKeys(
        wrappingKey,
        accountKey,
        blindIndexKey,
        keyVersion,
        "",
      )),
      wrapAlgorithm: PASSWORD_WRAP_ALGORITHM,
    };
  }

  async function unwrapPasswordEnvelope(
    password: string,
    envelope: PasswordEnvelopeInput,
  ): Promise<{ accountKey: CryptoKey; blindIndexKey: CryptoKey }> {
    const wrappingKey = await derivePasswordWrappingKey(password, envelope);
    return openKeys(wrappingKey, envelope, "");
  }

  /** The account and blind-index keys wrapped under `wrappingKey`; the AAD prefix keeps password and recovery wraps apart. */
  async function sealKeys(
    wrappingKey: CryptoKey,
    accountKey: CryptoKey,
    blindIndexKey: CryptoKey,
    keyVersion: number,
    aadPrefix: WrapAadPrefix,
  ): Promise<RecoveryEnvelopePayload> {
    if (getAccountKeyVersion(accountKey) !== keyVersion)
      throw new Error("Account key generation does not match the envelope.");
    const rawAccountKey = await encodeAccountKey(accountKey);
    const rawBlindIndexKey = await crypto.subtle.exportKey(
      "raw",
      blindIndexKey,
    );
    const wrappedAccountKey = await encryptBytes(
      wrappingKey,
      rawAccountKey,
      `${aadPrefix}account-key:${keyVersion}`,
    );
    const wrappedSearchKey = await encryptBytes(
      wrappingKey,
      rawBlindIndexKey,
      `${aadPrefix}blind-index-key:${keyVersion}`,
    );
    return {
      wrappedAccountKey: JSON.stringify(wrappedAccountKey),
      wrappedSearchKey: JSON.stringify(wrappedSearchKey),
      keyVersion,
    };
  }

  async function openKeys(
    wrappingKey: CryptoKey,
    envelope: RecoveryEnvelopePayload,
    aadPrefix: WrapAadPrefix,
  ): Promise<{ accountKey: CryptoKey; blindIndexKey: CryptoKey }> {
    const rawAccountKey = await decryptBytes(
      wrappingKey,
      parseEncryptedBinaryPayload(envelope.wrappedAccountKey),
      `${aadPrefix}account-key:${envelope.keyVersion}`,
    );
    const rawBlindIndexKey = await decryptBytes(
      wrappingKey,
      parseEncryptedBinaryPayload(envelope.wrappedSearchKey),
      `${aadPrefix}blind-index-key:${envelope.keyVersion}`,
    );

    const accountKey = await importAccountKey(rawAccountKey);
    if (getAccountKeyVersion(accountKey) !== envelope.keyVersion)
      throw new Error("Account key generation does not match the envelope.");
    const blindIndexKey = await crypto.subtle.importKey(
      "raw",
      rawBlindIndexKey,
      HMAC_ALGORITHM,
      true,
      ["sign"],
    );

    return { accountKey, blindIndexKey };
  }

  async function deriveRecoveryKeyBytes(
    secret: Uint8Array,
    info: string,
  ): Promise<Uint8Array<ArrayBuffer>> {
    assertRecoverySecret(secret);
    return hkdfSha256(crypto, new Uint8Array(secret), info);
  }

  async function deriveRecoveryWrappingKey(
    secret: Uint8Array,
  ): Promise<CryptoKey> {
    const raw = await deriveRecoveryKeyBytes(secret, RECOVERY_WRAP_INFO);
    return crypto.subtle.importKey("raw", raw, AES_GCM_ALGORITHM, false, [
      "encrypt",
      "decrypt",
    ]);
  }

  function generateSharedKey(): Uint8Array {
    return crypto.getRandomValues(new Uint8Array(AES_GCM_KEY_BYTES));
  }

  async function importSharedKey(raw: Uint8Array): Promise<CryptoKey> {
    if (raw.length !== AES_GCM_KEY_BYTES) throw new Error("A shared key has the wrong size.");
    return crypto.subtle.importKey("raw", new Uint8Array(raw), AES_GCM_ALGORITHM, false, [
      "encrypt",
      "decrypt",
    ]);
  }

  async function deriveRecoveryAuthKey(secret: Uint8Array): Promise<string> {
    const raw = await deriveRecoveryKeyBytes(secret, RECOVERY_AUTH_INFO);
    return `${RECOVERY_AUTH_KEY_PREFIX}${bytesToBase64Url(raw)}`;
  }

  async function createRecoveryEnvelope(
    accountKey: CryptoKey,
    blindIndexKey: CryptoKey,
    secret: Uint8Array,
    keyVersion: number = getAccountKeyVersion(accountKey),
  ): Promise<RecoveryEnvelopePayload> {
    const wrappingKey = await deriveRecoveryWrappingKey(secret);
    return sealKeys(
      wrappingKey,
      accountKey,
      blindIndexKey,
      keyVersion,
      "recovery-",
    );
  }

  async function unwrapRecoveryEnvelope(
    secret: Uint8Array,
    envelope: RecoveryEnvelopePayload,
  ): Promise<{ accountKey: CryptoKey; blindIndexKey: CryptoKey }> {
    return openKeys(
      await deriveRecoveryWrappingKey(secret),
      envelope,
      "recovery-",
    );
  }

  async function generateRecoveryKey(): Promise<{
    secret: Uint8Array;
    recoveryKey: string;
  }> {
    const secret = generateRecoverySecret(crypto);
    return { secret, recoveryKey: await formatRecoveryKey(crypto, secret) };
  }

  async function unwrapAccountKey(
    wrappedKey: string,
    privateKey: CryptoKey,
  ): Promise<CryptoKey> {
    if (privateKey.algorithm.name === "AES-GCM") {
      return importAccountKey(
        await decryptBytes(
          privateKey,
          parseEncryptedBinaryPayload(wrappedKey),
          "device-account-key:v2",
        ),
      );
    }
    return crypto.subtle.unwrapKey(
      "raw",
      base64UrlToArrayBuffer(wrappedKey),
      privateKey,
      { name: "RSA-OAEP" },
      AES_GCM_ALGORITHM,
      true,
      ["encrypt", "decrypt"],
    );
  }

  async function unwrapBlindIndexKey(
    wrappedKey: string,
    privateKey: CryptoKey,
  ): Promise<CryptoKey> {
    if (privateKey.algorithm.name === "AES-GCM") {
      const raw = await decryptBytes(
        privateKey,
        parseEncryptedBinaryPayload(wrappedKey),
        "device-search-key:v2",
      );
      return crypto.subtle.importKey("raw", raw, HMAC_ALGORITHM, true, [
        "sign",
      ]);
    }
    return crypto.subtle.unwrapKey(
      "raw",
      base64UrlToArrayBuffer(wrappedKey),
      privateKey,
      { name: "RSA-OAEP" },
      HMAC_ALGORITHM,
      true,
      ["sign"],
    );
  }

  async function encryptJsonPayload(
    key: CryptoKey,
    payload: unknown,
    additionalData?: string,
  ): Promise<EncryptedJsonPayload> {
    const iv = crypto.getRandomValues(new Uint8Array(GCM_IV_BYTES));
    const data = textEncoder.encode(JSON.stringify(payload));
    const ciphertext = await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        ...(additionalData
          ? { additionalData: textEncoder.encode(additionalData) }
          : {}),
      },
      key,
      data,
    );

    return {
      version: getAccountKeyVersion(key),
      algorithm: "AES-GCM",
      iv: bytesToBase64Url(iv),
      ciphertext: bytesToBase64Url(new Uint8Array(ciphertext)),
    };
  }

  async function decryptJsonPayload<T>(
    key: CryptoKey,
    payload: EncryptedJsonPayload,
    additionalData?: string,
  ): Promise<T> {
    if (!Number.isInteger(payload.version) || payload.version < 1)
      throw new Error("Invalid encrypted content version.");
    if (payload.version >= 2 && payload.version !== getAccountKeyVersion(key))
      throw new Error("Encrypted content requires the current account key.");
    const candidates =
      payload.version >= 2 ? [key] : [key, ...getLegacyAccountKeys(key)];
    let plaintext: ArrayBuffer | undefined;
    for (const candidate of candidates) {
      plaintext = await decryptBytes(candidate, payload, additionalData).catch(
        () => undefined,
      );
      if (plaintext) break;
    }
    if (!plaintext) throw new Error("Encrypted content could not be opened.");

    const decoded: unknown = JSON.parse(textDecoder.decode(plaintext));
    // AES-GCM authenticates the plaintext, so its shape is whatever this device encrypted.
    return decoded as T;
  }

  async function createBlindIndexTokens(
    blindIndexKey: CryptoKey,
    value: string,
  ): Promise<string[]> {
    const tokens = normalizeBlindIndexText(value);

    if (tokens.length === 0) {
      return [];
    }

    return Promise.all(
      tokens.map(async (token) => {
        const signature = await crypto.subtle.sign(
          "HMAC",
          blindIndexKey,
          textEncoder.encode(token),
        );

        return bytesToBase64Url(new Uint8Array(signature));
      }),
    );
  }

  function generateDeviceId(): string {
    return crypto.randomUUID();
  }

  async function deriveAuthKey(
    password: string,
    email: string,
  ): Promise<string> {
    const passwordKey = await crypto.subtle.importKey(
      "raw",
      textEncoder.encode(password.normalize("NFKC")),
      PBKDF2_ALGORITHM,
      false,
      ["deriveKey"],
    );
    // The provider has no deriveBits, so the 32 bytes come out as an exportable AES key.
    const derived = await crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt: textEncoder.encode(
          `${AUTH_KEY_SALT_PREFIX}${email.trim().toLowerCase()}`,
        ),
        iterations: AUTH_KEY_ITERATIONS,
        hash: "SHA-256",
      },
      passwordKey,
      AES_GCM_ALGORITHM,
      true,
      ["encrypt"],
    );
    const raw = await crypto.subtle.exportKey("raw", derived);
    return `${AUTH_KEY_PREFIX}${bytesToBase64Url(new Uint8Array(raw))}`;
  }

  return {
    generateWrappingKeyPair,
    generateDeviceWrappingKey,
    migrateAccountKey,
    exportWrappingPublicKey,
    generateAccountKey,
    generateBlindIndexKey,
    wrapSymmetricKey,
    unwrapAccountKey,
    unwrapBlindIndexKey,
    encryptJsonPayload,
    decryptJsonPayload,
    generateSharedKey,
    importSharedKey,
    createBlindIndexTokens,
    createPasswordEnvelope,
    unwrapPasswordEnvelope,
    generatePasswordSalt,
    generateDeviceId,
    deriveAuthKey,
    generateRecoveryKey,
    parseRecoveryKey: (value: string) => parseRecoveryKey(crypto, value),
    deriveRecoveryAuthKey,
    createRecoveryEnvelope,
    unwrapRecoveryEnvelope,
  };
}
