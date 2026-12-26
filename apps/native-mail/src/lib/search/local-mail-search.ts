import {
  applyMailListFilters,
  fieldSearchConditions,
  indexedMailFiles,
  LOCAL_MAIL_SEARCH_LIMIT,
  searchIndexedMailboxMessages,
  type MailListFilters,
  type MailSearchFieldValues,
  type PrivateMailSearchResult,
} from "@workspace/calendar-core";
import { isNativeTitleIndexEnabled } from "@workspace/native-core/lib/search/title-index-store";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import type { JmapEmailMessage } from "@/lib/mail/types";
import { loadStoredMailDocuments } from "./stored-mail-documents";

/** Field search on this device while the private index is on, so the words never reach the mail server; null means the index is off. */
export async function searchMailboxLocally(input: {
  runtime: MailRuntime;
  mailboxId: string;
  fields: MailSearchFieldValues;
  listFilters: MailListFilters;
  timezone?: string;
}): Promise<PrivateMailSearchResult<JmapEmailMessage> | null> {
  if (!(await isNativeTitleIndexEnabled())) return null;
  const { documents, coverage } = await loadStoredMailDocuments();
  const result = await searchIndexedMailboxMessages({
    documents,
    mailboxId: input.mailboxId,
    conditions: [...fieldSearchConditions(input.fields), ...(input.listFilters.attachments ? [{ hasAttachment: true }] : [])],
    timezone: input.timezone,
    limit: LOCAL_MAIL_SEARCH_LIMIT,
    getMessagesByIds: (ids) =>
      input.runtime.client.getMessagesByIds(input.runtime.session, ids, { view: "row" }),
  });
  return {
    messages: applyMailListFilters(result.messages, input.listFilters, {
      now: new Date(),
      timezone: input.timezone,
      files: indexedMailFiles(documents),
    }),
    coverage,
    matchCount: result.matchCount,
    limit: LOCAL_MAIL_SEARCH_LIMIT,
  };
}
