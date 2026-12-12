import {
  createEmptyRecentContactsPayload,
  sanitizeRecentContactsPayload,
  type RecentContactsPayload,
} from "@workspace/calendar-core";
import { parseEncryptedJsonPayload, type E2eeModule } from "@workspace/e2ee";
import type { CalendarApiService } from "./calendar-api-service";

const ENCRYPTION_KEY_VERSION = 1;
const RECENT_CONTACTS_AAD = `recent-contacts:v${ENCRYPTION_KEY_VERSION}`;

type RecentContactsApi = Pick<
  CalendarApiService,
  "getRecentContacts" | "putRecentContacts"
>;
type RecentContactsCrypto = Pick<
  E2eeModule,
  "decryptJsonPayload" | "encryptJsonPayload"
>;

/** The account's recent contacts; empty when none are stored or they do not open with its key. */
export async function readRecentContacts(
  api: RecentContactsApi,
  accountKey: CryptoKey,
  e2ee: RecentContactsCrypto,
): Promise<RecentContactsPayload> {
  const record = await api.getRecentContacts();
  if (!record) {
    return createEmptyRecentContactsPayload();
  }

  const encryptedPayload = parseEncryptedJsonPayload(record.encryptedContent);
  if (!encryptedPayload) {
    return createEmptyRecentContactsPayload();
  }

  try {
    const decrypted = await e2ee.decryptJsonPayload<RecentContactsPayload>(
      accountKey,
      encryptedPayload,
      RECENT_CONTACTS_AAD,
    );
    return sanitizeRecentContactsPayload(decrypted);
  } catch {
    return createEmptyRecentContactsPayload();
  }
}

export async function writeRecentContacts(
  api: RecentContactsApi,
  accountKey: CryptoKey,
  e2ee: RecentContactsCrypto,
  payload: RecentContactsPayload,
): Promise<void> {
  const encrypted = await e2ee.encryptJsonPayload(
    accountKey,
    sanitizeRecentContactsPayload(payload),
    RECENT_CONTACTS_AAD,
  );

  await api.putRecentContacts({
    encryptedContent: JSON.stringify(encrypted),
    encryptionKeyVersion: ENCRYPTION_KEY_VERSION,
  });
}
