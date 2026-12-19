import { AES_GCM_KEY_BYTES } from "@workspace/calendar-core/crypto-policy";
import type { Argon2idParams } from "@workspace/e2ee";
import { loadQuickCrypto } from "./load-quick-crypto";

/** Prefer the worker thread so a vault unlock does not stall the UI. */
export async function quickArgon2id(
  password: Uint8Array,
  salt: Uint8Array,
  cost: Argon2idParams,
): Promise<Uint8Array | null> {
  const quickCrypto = loadQuickCrypto();
  const argon2 = quickCrypto?.argon2;
  const argon2Sync = quickCrypto?.argon2Sync;
  const params = {
    message: password,
    nonce: salt,
    parallelism: cost.parallelism,
    tagLength: AES_GCM_KEY_BYTES,
    memory: cost.memoryKiB,
    passes: cost.passes,
  };
  if (typeof argon2 === "function") {
    const derived = await new Promise<Uint8Array>((resolve, reject) => {
      argon2("argon2id", params, (error, key) =>
        error ? reject(error) : resolve(key),
      );
    });
    return new Uint8Array(derived);
  }
  if (typeof argon2Sync === "function") {
    return new Uint8Array(argon2Sync("argon2id", params));
  }
  return null;
}
