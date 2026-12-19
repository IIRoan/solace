import {
  calendarTitleDocuments, type TitleIndexDocument,
} from "@workspace/calendar-core";
import { loadIndexCorpus } from "./calendar-search-corpus";
import {
  captureNativeTitleIndexRequest,
  saveNativeTitleIndex,
} from "@workspace/native-core/lib/search/title-index-store";

async function loadCalendarTitles(
  accountId: string,
  signal?: AbortSignal,
): Promise<TitleIndexDocument[]> {
  const events = await loadIndexCorpus(accountId, signal);
  return calendarTitleDocuments(events);
}

export async function rebuildNativeTitleIndex(input: {
  accountId: string;
  isCurrent?: () => boolean;
  signal?: AbortSignal;
}): Promise<TitleIndexDocument[]> {
  const owner = captureNativeTitleIndexRequest(input.accountId);
  const request = { ...owner, isCurrent: () => owner.isCurrent() && (input.isCurrent?.() ?? true) };
  if (!request.isCurrent()) throw new Error("Private search was cancelled.");
  const documents = await loadCalendarTitles(input.accountId, input.signal);
  await saveNativeTitleIndex({
    accountId: input.accountId,
    documents,
    request,
  });
  if (!request.isCurrent()) throw new Error("Private search was cancelled.");
  return documents;
}
