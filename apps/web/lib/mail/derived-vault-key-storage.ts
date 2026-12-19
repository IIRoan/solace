import { withDerivedKeyStore as withStore } from "./vault-storage";

/** A non-extractable CryptoKey, so page script can use the cached key but never read its bytes. */
type DerivedVaultKeyRecord = {
  userId: string;
  key: CryptoKey;
  updatedAt: string;
};

function isCryptoKey(value: unknown): value is CryptoKey {
  return typeof CryptoKey !== "undefined" && value instanceof CryptoKey;
}

export async function getStoredDerivedVaultKey(
  userId: string,
): Promise<CryptoKey | null> {
  const normalized = userId.trim();
  if (!normalized) return null;
  const record = await withStore<{ key?: unknown }>("readonly", (store) =>
    store.get(normalized),
  );
  if (isCryptoKey(record?.key)) return record.key;
  // Earlier builds stored the raw key bytes here; dropping them costs one Argon2id pass.
  if (record) await deleteStoredDerivedVaultKey(normalized);
  return null;
}

export async function putStoredDerivedVaultKey(
  userId: string,
  key: CryptoKey,
): Promise<void> {
  const normalized = userId.trim();
  if (!normalized || key.extractable) return;
  await withStore("readwrite", (store) =>
    store.put({
      userId: normalized,
      key,
      updatedAt: new Date().toISOString(),
    } satisfies DerivedVaultKeyRecord),
  );
}

export async function deleteStoredDerivedVaultKey(
  userId: string,
): Promise<void> {
  const normalized = userId.trim();
  if (!normalized) return;
  await withStore("readwrite", (store) => store.delete(normalized));
}
