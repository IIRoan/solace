import { createIdbStore } from "@/lib/idb-store";
import type { MailVaultBackupRecord } from "./types";

export const MAIL_VAULT_DATABASE_NAME = "solace-mail";
/** Bumped to 2 so derived-vault-keys can share this DB (see derived-vault-key-storage). */
const DATABASE_VERSION = 2;
const STORE_NAME = "vault-backups";
const DERIVED_KEY_STORE = "derived-vault-keys";

const stores = { [STORE_NAME]: "email", [DERIVED_KEY_STORE]: "userId" };
const { withStore } = createIdbStore(
  MAIL_VAULT_DATABASE_NAME,
  DATABASE_VERSION,
  stores,
  STORE_NAME,
  "Failed to open the mail vault store.",
);
export const { withStore: withDerivedKeyStore } = createIdbStore(
  MAIL_VAULT_DATABASE_NAME,
  DATABASE_VERSION,
  stores,
  DERIVED_KEY_STORE,
  "Failed to open the derived vault key store.",
);

export async function getStoredMailVault(
  email: string,
): Promise<MailVaultBackupRecord | null> {
  return withStore<MailVaultBackupRecord>("readonly", (store) =>
    store.get(email.toLowerCase()),
  );
}

export async function putStoredMailVault(
  record: MailVaultBackupRecord,
): Promise<void> {
  await withStore("readwrite", (store) =>
    store.put({
      ...record,
      email: record.email.toLowerCase(),
    }),
  );
}
