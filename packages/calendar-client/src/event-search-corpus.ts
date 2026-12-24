import { chunkArray } from "@workspace/calendar-core";
import type {
  CalendarEvent,
  EventSearchCorpusParams,
} from "@workspace/calendar-core";
import type { CalendarApiService } from "./calendar-api-service";

const PAGE_SIZE = 1000;
const SEAL_BATCH_SIZE = 4;

interface CorpusPage<T> {
  events: T[];
  nextAfterId: string | null;
}

/** Reads the corpus to its end, each page behind the last event of the one before. */
export async function readCorpusPages<T>(
  readPage: (page: { limit: number; afterId?: string }) => Promise<CorpusPage<T>>,
  signal?: AbortSignal,
): Promise<T[]> {
  const events: T[] = [];
  let afterId: string | undefined;
  do {
    const page = await readPage({ limit: PAGE_SIZE, afterId });
    events.push(...page.events);
    afterId = page.nextAfterId ?? undefined;
  } while (afterId && !signal?.aborted);
  return events;
}

/** Every page of the owner's events, decrypted on the device, so searching them sends no words to the server. */
export async function loadEventSearchCorpus(
  api: Pick<CalendarApiService, "getEventSearchCorpus">,
  params: Pick<EventSearchCorpusParams, "readableInvitations" | "includeExceptions"> = {},
  signal?: AbortSignal,
): Promise<CalendarEvent[]> {
  return readCorpusPages(
    (page) => api.getEventSearchCorpus({ ...params, ...page }, signal),
    signal,
  );
}

/** Seals every invitation copy the server still stores readable; one that fails waits for the next start. */
export async function sealReadableInvitations(
  api: Pick<
    CalendarApiService,
    "getEventSearchCorpus" | "sealImportedInvitationIfNeeded"
  >,
  isCurrent: () => boolean,
): Promise<void> {
  const readable = await loadEventSearchCorpus(api, {
    readableInvitations: true,
  });
  for (const batch of chunkArray(readable, SEAL_BATCH_SIZE)) {
    if (!isCurrent()) return;
    await Promise.all(batch.map((event) => api.sealImportedInvitationIfNeeded(event)));
  }
}
