import { AES_GCM_KEY_BYTES } from "@workspace/calendar-core/crypto-policy";
/** Native CryptoProvider over react-native-quick-crypto's SubtleCrypto; expo-crypto supplies the CSPRNG. */
import type { Argon2idDerive, CryptoProvider } from "@workspace/e2ee";
import * as ExpoCrypto from "expo-crypto";
import { Platform } from "react-native";
import { createLogger } from "@workspace/logger";
import {
  detectRuntime,
  getRuntimeDisplayName,
  supportsSubtleCrypto,
} from "@workspace/runtime";
import { loadQuickCrypto } from "./load-quick-crypto";

const log = createLogger("native:crypto");
const runtime = detectRuntime({ platformOs: Platform.OS });

let backendLogged = false;

function logBackendOnce(level: "info" | "warn", message: string) {
  if (backendLogged) return;
  backendLogged = true;
  log[level](message);
}

function missingSubtleMessage() {
  const runtimeName = getRuntimeDisplayName(runtime);
  return runtime.isExpoGo
    ? `crypto.subtle is unavailable on ${runtimeName}: Expo Go is not supported, use a development client built with react-native-quick-crypto.`
    : `crypto.subtle is unavailable on ${runtimeName}: rebuild the development client so react-native-quick-crypto is linked at app entry.`;
}

/** Resolve the native crypto.subtle, or null when the runtime lacks a usable one (common on Hermes). */
function resolveSubtleCrypto(): SubtleCrypto | null {
  const cryptoRef = globalThis.crypto;
  if (!cryptoRef?.subtle) {
    return null;
  }

  if (!supportsSubtleCrypto({ runtime, cryptoRef })) {
    return null;
  }

  return cryptoRef.subtle;
}

function createSubtleCryptoProvider(subtle: SubtleCrypto): CryptoProvider {
  return {
    randomUUID: () => ExpoCrypto.randomUUID(),
    getRandomValues: (buffer: Uint8Array): Uint8Array => {
      ExpoCrypto.getRandomValues(buffer as Uint8Array<ArrayBuffer>);
      return buffer;
    },
    subtle: {
      generateKey: (
        // Algorithm descriptor forwarded verbatim; the runtime rejects unknown algorithms inside subtle.generateKey.
        algorithm: any,
        _extractable: boolean,
        keyUsages: string[],
      ) =>
        // Always generate extractable keys on native. The e2ee module creates RSA wrapping keys with extractable:false, but we must persist them to SecureStore (the secure enclave IS the key store here). The native WebCrypto runtime enforces the flag strictly, so without this override exportKey("jwk", privateKey) throws InvalidAccessError.
        subtle.generateKey(
          algorithm,
          true,
          keyUsages as KeyUsage[],
          // quick-crypto types the return as CryptoKey | CryptoKeyPair; e2ee only requests single symmetric keys here.
        ) as unknown as Promise<CryptoKey>,
      importKey: (
        format: string,
        // Key bytes or JWK forwarded verbatim; the runtime validates the data against the format.
        keyData: any,
        // Algorithm descriptor forwarded verbatim; the runtime rejects unknown algorithms inside subtle.importKey.
        algorithm: any,
        extractable: boolean,
        keyUsages: string[],
      ) =>
        subtle.importKey(
          // Fixed WebCrypto key-format names from e2ee; quick-crypto's ImportFormat union is narrower than the provider's string.
          format as any,
          keyData,
          algorithm,
          extractable,
          keyUsages as KeyUsage[],
        ),
      exportKey: (format: string, key: CryptoKey) =>
        // Fixed WebCrypto key-format name; quick-crypto types the result as ArrayBuffer | JWK, so callers read the runtime value.
        subtle.exportKey(format as any, key) as unknown as Promise<ArrayBuffer>,
      // Algorithm descriptor forwarded verbatim; the runtime rejects unknown algorithms inside subtle.encrypt.
      encrypt: (algorithm: any, key: CryptoKey, data: BufferSource) =>
        subtle.encrypt(algorithm, key, data),
      // Algorithm descriptor forwarded verbatim; the runtime rejects unknown algorithms inside subtle.decrypt.
      decrypt: (algorithm: any, key: CryptoKey, data: BufferSource) =>
        subtle.decrypt(algorithm, key, data),
      unwrapKey: (
        format: string,
        wrappedKey: BufferSource,
        unwrappingKey: CryptoKey,
        // Algorithm descriptor forwarded verbatim; the runtime rejects unknown algorithms inside subtle.unwrapKey.
        unwrapAlgo: any,
        // Algorithm descriptor forwarded verbatim; the runtime rejects unknown algorithms inside subtle.unwrapKey.
        unwrappedKeyAlgo: any,
        extractable: boolean,
        keyUsages: string[],
      ) =>
        subtle.unwrapKey(
          // Fixed WebCrypto key-format names from e2ee; quick-crypto's ImportFormat union is narrower than the provider's string.
          format as any,
          wrappedKey,
          unwrappingKey,
          unwrapAlgo,
          unwrappedKeyAlgo,
          extractable,
          keyUsages as KeyUsage[],
        ),
      // Algorithm descriptor forwarded verbatim; the runtime rejects unknown algorithms inside subtle.sign.
      sign: (algorithm: any, key: CryptoKey, data: BufferSource) =>
        subtle.sign(algorithm, key, data),
      deriveKey: (
        // Algorithm descriptor forwarded verbatim; the runtime rejects unknown algorithms inside subtle.deriveKey.
        algorithm: any,
        baseKey: CryptoKey,
        // Algorithm descriptor forwarded verbatim; the runtime rejects unknown algorithms inside subtle.deriveKey.
        derivedKeyType: any,
        extractable: boolean,
        keyUsages: string[],
      ) =>
        subtle.deriveKey(
          algorithm,
          baseKey,
          derivedKeyType,
          extractable,
          keyUsages as KeyUsage[],
        ),
    },
  };
}

/** Password-envelope Argon2id in OpenSSL; there is no JS fallback, since 64 MiB of Argon2 in Hermes is far too slow. */
export const nativeArgon2id: Argon2idDerive = async (
  password,
  salt,
  params,
) => {
  const argon2Sync = loadQuickCrypto()?.argon2Sync;
  if (typeof argon2Sync !== "function") {
    throw new Error(
      "Argon2id is unavailable: rebuild the app with react-native-quick-crypto.",
    );
  }
  const derived = argon2Sync("argon2id", {
    message: password,
    nonce: salt,
    parallelism: params.parallelism,
    tagLength: AES_GCM_KEY_BYTES,
    memory: params.memoryKiB,
    passes: params.passes,
  });
  return new Uint8Array(derived);
};

/** Build the CryptoProvider for this runtime; throws when no native crypto.subtle is linked. */
export function createNativeCryptoProvider(): CryptoProvider {
  const subtle = resolveSubtleCrypto();

  if (subtle) {
    logBackendOnce(
      "info",
      `Using native SubtleCrypto for E2EE on ${getRuntimeDisplayName(runtime)}.`,
    );
    return createSubtleCryptoProvider(subtle);
  }

  throw new Error(missingSubtleMessage());
}
