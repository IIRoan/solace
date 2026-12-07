import { createE2eeModule, type CryptoProvider } from "@workspace/e2ee";
import { detectRuntime, supportsSubtleCrypto } from "@workspace/runtime";

// Re-export types from the shared package
export type {
  EncryptedJsonPayload,
  EncryptedBinaryPayload,
  PasswordEnvelopePayload,
} from "@workspace/e2ee";
export {
  isEncryptedJsonPayload,
  parseEncryptedJsonPayload,
  PASSWORD_KDF_ALGORITHM,
  PASSWORD_WRAP_ALGORITHM,
} from "@workspace/e2ee";

// Web-specific: check if Web Crypto API is available
export function isWebCryptoAvailable(): boolean {
  return supportsSubtleCrypto({ runtime: detectRuntime() });
}

const webCrypto: CryptoProvider =
  // DOM Crypto implements every provider method with narrower platform signatures.
  globalThis.crypto as unknown as CryptoProvider;

// Create the E2EE module instance with web crypto
export const e2eeModule = createE2eeModule(webCrypto, {
  argon2id: async (password, salt, params) =>
    (await import("./mail/vault-kdf")).argon2idBytes(password, salt, params),
});

// Re-export all functions from the module for backward compatibility
export const generateWrappingKeyPair = e2eeModule.generateWrappingKeyPair;
export const generateDeviceWrappingKey = e2eeModule.generateDeviceWrappingKey;
export const migrateAccountKey = e2eeModule.migrateAccountKey;
export const deriveAuthKey = e2eeModule.deriveAuthKey;
export const exportWrappingPublicKey = e2eeModule.exportWrappingPublicKey;
export const generateAccountKey = e2eeModule.generateAccountKey;
export const generateBlindIndexKey = e2eeModule.generateBlindIndexKey;
export const wrapSymmetricKey = e2eeModule.wrapSymmetricKey;
export const unwrapAccountKey = e2eeModule.unwrapAccountKey;
export const unwrapBlindIndexKey = e2eeModule.unwrapBlindIndexKey;
export const encryptJsonPayload = e2eeModule.encryptJsonPayload;
export const decryptJsonPayload = e2eeModule.decryptJsonPayload;
export const generateSharedKey = e2eeModule.generateSharedKey;
export const importSharedKey = e2eeModule.importSharedKey;
export const createBlindIndexTokens = e2eeModule.createBlindIndexTokens;
export const createPasswordEnvelope = e2eeModule.createPasswordEnvelope;
export const unwrapPasswordEnvelope = e2eeModule.unwrapPasswordEnvelope;
export const generatePasswordSalt = e2eeModule.generatePasswordSalt;
export const generateDeviceId = e2eeModule.generateDeviceId;
