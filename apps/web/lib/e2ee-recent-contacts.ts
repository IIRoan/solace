import {
  readRecentContacts,
  writeRecentContacts,
} from "@workspace/calendar-client";
import {
  recordRecentContactUsage,
  type RecentContactContext,
  type RecentContactUsageInput,
  type RecentContactsPayload,
} from "@workspace/calendar-core";
import { e2eeModule } from "./e2ee-crypto";
import { getEncryptionSession } from "./e2ee-payloads";
import { calendarApiService } from "./calendar-api-service";

export async function loadRecentContacts(): Promise<RecentContactsPayload | null> {
  const session = await getEncryptionSession();
  if (!session) {
    return null;
  }

  return readRecentContacts(calendarApiService, session.accountKey, e2eeModule);
}

export async function saveRecentContacts(
  payload: RecentContactsPayload,
): Promise<boolean> {
  const session = await getEncryptionSession();
  if (!session) {
    return false;
  }

  await writeRecentContacts(
    calendarApiService,
    session.accountKey,
    e2eeModule,
    payload,
  );
  return true;
}

export async function recordRecentContacts(
  entries: RecentContactUsageInput[],
  context: RecentContactContext,
): Promise<RecentContactsPayload | null> {
  if (entries.length === 0) {
    return null;
  }

  const current = await loadRecentContacts();
  if (!current) {
    return null;
  }

  const next = recordRecentContactUsage(current, entries, context);
  const saved = await saveRecentContacts(next);
  return saved ? next : null;
}
