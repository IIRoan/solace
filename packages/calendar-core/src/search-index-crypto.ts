import { base64UrlToBytes, bytesToBase64Url } from "./byte-encoding";
import { AES_GCM_ALGORITHM, CRYPTO_POLICY } from "./crypto-policy";

export { bytesToBase64Url };

const IV_BYTES = CRYPTO_POLICY.aesGcm.ivBytes;

export type EncryptedSearchShard = {
  version: 1;
  algorithm: "AES-GCM";
  iv: string;
  ciphertext: string;
  updatedAt: string;
  itemCount: number;
};

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function requireSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("WebCrypto is unavailable for the private search index.");
  }
  return subtle;
}

export async function generateLocalSearchIndexKey(
  options: { extractable?: boolean } = {},
): Promise<CryptoKey> {
  return requireSubtle().generateKey(
    AES_GCM_ALGORITHM,
    options.extractable === true,
    ["encrypt", "decrypt"],
  );
}

export async function exportLocalSearchIndexKey(
  key: CryptoKey,
): Promise<string> {
  const raw = await requireSubtle().exportKey("raw", key);
  return bytesToBase64Url(new Uint8Array(raw));
}

export async function importLocalSearchIndexKey(
  raw: string,
  options: { extractable?: boolean } = {},
): Promise<CryptoKey> {
  return requireSubtle().importKey(
    "raw",
    base64UrlToBytes(raw),
    AES_GCM_ALGORITHM,
    options.extractable === true,
    ["encrypt", "decrypt"],
  );
}

export async function encryptSearchShard<T>(
  key: CryptoKey,
  value: T,
  options: { additionalData?: string; itemCount?: number } = {},
): Promise<EncryptedSearchShard> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const encoded = textEncoder.encode(JSON.stringify(value));
  const ciphertext = await requireSubtle().encrypt(
    {
      name: AES_GCM_ALGORITHM.name,
      iv,
      ...(options.additionalData
        ? { additionalData: textEncoder.encode(options.additionalData) }
        : {}),
    },
    key,
    encoded,
  );

  return {
    version: 1,
    algorithm: "AES-GCM",
    iv: bytesToBase64Url(iv),
    ciphertext: bytesToBase64Url(new Uint8Array(ciphertext)),
    updatedAt: new Date().toISOString(),
    itemCount: options.itemCount ?? 0,
  };
}

export async function decryptSearchShard<T>(
  key: CryptoKey,
  shard: EncryptedSearchShard,
  options: { additionalData?: string } = {},
): Promise<T> {
  if (shard.algorithm !== AES_GCM_ALGORITHM.name || shard.version !== 1) {
    throw new Error("Unsupported local search shard format.");
  }

  const plaintext = await requireSubtle().decrypt(
    {
      name: AES_GCM_ALGORITHM.name,
      iv: base64UrlToBytes(shard.iv),
      ...(options.additionalData
        ? { additionalData: textEncoder.encode(options.additionalData) }
        : {}),
    },
    key,
    base64UrlToBytes(shard.ciphertext),
  );

  // repo-rules-allow typescript-untrusted-input: plaintext is AES-GCM authenticated on-device data written by encryptSearchShard; callers catch failures and rebuild the index.
  return JSON.parse(textDecoder.decode(plaintext)) as T;
}
