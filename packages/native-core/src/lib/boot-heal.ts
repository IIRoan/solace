import { COOKIE_STORE_KEY, BA_CHUNK_MARKER } from "./auth-storage-keys";
import * as SecureStore from "expo-secure-store";
import { DEVICE_ONLY } from "./secure-store-chunked";

function isLegacyChunkMeta(raw: string): boolean {
  return /^\d+$/.test(raw);
}

function isCookieJar(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Boolean(parsed) && typeof parsed === "object" && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

function deleteSecureKey(key: string): void {
  try {
    // Best-effort cleanup; a failed delete only leaves a stale keychain entry.
    void SecureStore.deleteItemAsync(key).catch(() => undefined);
  } catch {
    // Best-effort cleanup.
  }
}

function healCookieJar(baseKey: string): void {
  const raw = SecureStore.getItem(baseKey);
  if (!raw) {
    return;
  }

  if (raw.startsWith(BA_CHUNK_MARKER)) {
    return;
  }

  if (isLegacyChunkMeta(raw)) {
    const legacyChunk = SecureStore.getItem(`${baseKey}_0`);
    const baChunk = SecureStore.getItem(`${baseKey}.0`);
    const joined = legacyChunk ?? baChunk;

    if (!joined || !isCookieJar(joined)) {
      deleteSecureKey(baseKey);
      deleteSecureKey(`${baseKey}_0`);
      deleteSecureKey(`${baseKey}.0`);
      return;
    }

    SecureStore.setItem(baseKey, joined, DEVICE_ONLY);
    deleteSecureKey(`${baseKey}_0`);
    deleteSecureKey(`${baseKey}.0`);
    return;
  }

  if (!isCookieJar(raw)) {
    deleteSecureKey(baseKey);
  }
}

/** Heal corrupt auth Keychain entries before Better Auth loads; iOS Keychain survives app delete and legacy chunk meta crashes cookie parsing. */
export function healAuthStorageAtBoot(): void {
  try {
    healCookieJar(COOKIE_STORE_KEY);
  } catch {
    // Never block app startup.
  }
}
