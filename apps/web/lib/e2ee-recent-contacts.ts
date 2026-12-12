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
import { waitForPendingE2eeBootstrap } from "./e2ee-bootstrap";
import { e2eeModule } from "./e2ee-crypto";
import { getActiveE2eeSession } from "./e2ee-session";
import { calendarApiService } from "./calendar-api-service";

async function getEncryptionSession() {
  let session = getActiveE2eeSession();

  if (session) {
    return session;
  }

  const pendingBootstrap = waitForPendingE2eeBootstrap();
  if (pendingBootstrap) {
    await pendingBootstrap.catch(() => undefined);
    session = getActiveE2eeSession();
  }

  return session;
}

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
