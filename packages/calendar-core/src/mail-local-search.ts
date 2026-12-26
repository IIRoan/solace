import { mayHoldMailFile, type KnownMailFiles } from "./mail-list-view-filter";
import { normalizeSearchText } from "./mail-search-relevance";
import {
  buildMailSearchFilters,
  toJmapUtcDate,
  type MailSearchFieldValues,
  type MailSearchFilterCondition,
} from "./mail-search-filter";
import { searchTitleIndex, type TitleIndexDocument } from "./title-search-index";

/** Bounds a mailbox search over the on-device index; matches are fetched by id, never by the words. */
export const LOCAL_MAIL_SEARCH_LIMIT = 200;

/** A search value as the normalized text to look for, or null when it is blank and matches anything. */
function toNeedle(query: string | undefined): string | null {
  const needle = query?.trim();
  return needle ? normalizeSearchText(needle) : null;
}

function includesNeedle(value: string | undefined, needle: string | null): boolean {
  return needle === null || normalizeSearchText(value ?? "").includes(needle);
}

function contains(value: string | undefined, query: string | undefined): boolean {
  return includesNeedle(value, toNeedle(query));
}

function receivedMs(document: TitleIndexDocument): number {
  return document.timestamp ? Date.parse(document.timestamp) : Number.NaN;
}

function hasIndexStageFields(condition: MailSearchFilterCondition): boolean {
  return Boolean(
    condition.from || condition.to || condition.subject || condition.body ||
      condition.text || condition.before || condition.after,
  );
}

/** True when part of the search can only be checked on messages fetched by id. */
export function hasRowStageConditions(conditions: MailSearchFilterCondition[]): boolean {
  return conditions.some(
    (condition) =>
      condition.hasAttachment || condition.isFlagged || condition.isUnread ||
      condition.isRead || condition.cc || condition.label ||
      condition.minSize !== undefined || condition.maxSize !== undefined ||
      (condition.inMailbox && condition.negated),
  );
}

type IndexStageCondition = ReturnType<typeof toIndexStageCondition>;

/** Everything a condition needs per document, worked out once per search. */
function toIndexStageCondition(
  condition: MailSearchFilterCondition,
  timezone: string | null | undefined,
) {
  const toMs = (value: string | undefined) => {
    const utcDate = value ? toJmapUtcDate(value, timezone) : null;
    return utcDate ? Date.parse(utcDate) : null;
  };
  return {
    negated: Boolean(condition.negated),
    from: toNeedle(condition.from),
    to: toNeedle(condition.to),
    subject: toNeedle(condition.subject),
    body: toNeedle(condition.body),
    hasText: Boolean(condition.text),
    text: toNeedle(condition.text),
    beforeMs: toMs(condition.before),
    afterMs: toMs(condition.after),
  };
}

function matchesIndexFields(
  document: TitleIndexDocument,
  condition: IndexStageCondition,
): boolean {
  const from = document.from ?? document.subtitle;
  if (!includesNeedle(from, condition.from)) return false;
  if (!includesNeedle(document.to, condition.to)) return false;
  if (!includesNeedle(document.title, condition.subject)) return false;
  if (!includesNeedle(document.body, condition.body)) return false;
  if (
    condition.hasText &&
    ![document.title, from, document.to, document.body].some(
      (value) => value && includesNeedle(value, condition.text),
    )
  ) {
    return false;
  }
  if (condition.beforeMs !== null && !(receivedMs(document) < condition.beforeMs)) return false;
  if (condition.afterMs !== null && !(receivedMs(document) >= condition.afterMs)) return false;
  return true;
}

/** Message ids in a mailbox matching the search on this device, best text match first, else newest first. */
export function searchIndexedMailbox(
  documents: TitleIndexDocument[],
  input: {
    mailboxId: string;
    text?: string;
    conditions?: MailSearchFilterCondition[];
    timezone?: string | null;
    limit?: number;
  },
): string[] {
  // A stage skips conditions with none of its fields, and inverts only the negated ones it owns.
  const conditions = (input.conditions ?? [])
    .filter(hasIndexStageFields)
    .map((condition) => toIndexStageCondition(condition, input.timezone));
  const fileConditions = (input.conditions ?? []).filter((condition) => condition.hasAttachment);
  const matching = documents.filter(
    (document) =>
      document.source === "mail" &&
      document.mailboxIds?.includes(input.mailboxId) &&
      conditions.every(
        (condition) => matchesIndexFields(document, condition) !== condition.negated,
      ) &&
      // Known files are checked before the limit, so newer mail without one never crowds out a match.
      fileConditions.every(({ negated }) => document.hasFile !== Boolean(negated)),
  );
  const text = input.text?.trim();
  const ranked = text
    ? searchTitleIndex(matching, text, matching.length).map((hit) => hit.document)
    : matching
        .map((document) => ({ document, received: receivedMs(document) || 0 }))
        .sort((left, right) => right.received - left.received)
        .map((entry) => entry.document);
  return ranked
    .slice(0, input.limit ?? LOCAL_MAIL_SEARCH_LIMIT)
    .map(mailDocumentMessageId);
}

function mailDocumentMessageId(document: TitleIndexDocument): string {
  return document.messageId ?? document.id.replace(/^mail:/, "");
}

/** What the index read about each message's files, for the attachment filters. */
export function indexedMailFiles(documents: readonly TitleIndexDocument[]): KnownMailFiles {
  return new Map(
    documents.flatMap((document) =>
      document.hasFile === undefined ? [] : [[mailDocumentMessageId(document), document.hasFile] as const],
    ),
  );
}

export type MailSearchRowMessage = Parameters<typeof mayHoldMailFile>[0] & {
  keywords?: Record<string, boolean> | null;
  cc?: { email?: string | null; name?: string | null }[] | null;
  size?: number | null;
  mailboxIds?: Record<string, boolean> | null;
};

function matchesRowFields(
  message: MailSearchRowMessage,
  condition: MailSearchFilterCondition,
  files: KnownMailFiles | undefined,
): boolean {
  const size = message.size;
  return (
    (!condition.hasAttachment || mayHoldMailFile(message, files)) &&
    (!condition.isFlagged || message.keywords?.$flagged === true) &&
    (!condition.isUnread || message.keywords?.$seen !== true) &&
    (!condition.isRead || message.keywords?.$seen === true) &&
    (!condition.cc ||
      (message.cc ?? []).some((address) =>
        contains(`${address.name ?? ""} ${address.email ?? ""}`, condition.cc),
      )) &&
    (!condition.label || message.keywords?.[`label:${condition.label.id}`] === true) &&
    (condition.minSize === undefined || (typeof size === "number" && size >= condition.minSize)) &&
    (condition.maxSize === undefined || (typeof size === "number" && size <= condition.maxSize)) &&
    (!condition.inMailbox || !condition.negated || message.mailboxIds?.[condition.inMailbox.id] === true)
  );
}

/** The keyword, attachment, cc, label, size and excluded-folder parts of a search, checked on the messages fetched by id. */
export function matchesMessageConditions(
  message: MailSearchRowMessage,
  conditions: MailSearchFilterCondition[],
  files?: KnownMailFiles,
): boolean {
  return conditions.every(
    (condition) =>
      !hasRowStageConditions([condition]) ||
      matchesRowFields(message, condition, files) !== Boolean(condition.negated),
  );
}

/** Searches one mailbox on this device and fetches the hits by id, so the words never reach the mail server. */
export async function searchIndexedMailboxMessages<T extends MailSearchRowMessage & { id: string }>(input: {
  documents: TitleIndexDocument[];
  mailboxId: string;
  text?: string;
  conditions: MailSearchFilterCondition[];
  timezone?: string | null;
  limit: number;
  getMessagesByIds: (ids: string[]) => Promise<T[]>;
}): Promise<{ messages: T[]; matchCount: number }> {
  const { mailboxId, conditions, limit } = input;
  const ids = searchIndexedMailbox(input.documents, {
    mailboxId,
    text: input.text,
    conditions,
    timezone: input.timezone,
    limit: hasRowStageConditions(conditions) ? LOCAL_MAIL_SEARCH_LIMIT : limit,
  });
  const files = indexedMailFiles(input.documents);
  const messages = ids.length > 0 ? await input.getMessagesByIds(ids) : [];
  return {
    messages: orderByIds(messages, ids)
      // The index can still list a message in a folder it has left, such as one moved to Trash.
      .filter((message) => message.mailboxIds?.[mailboxId] === true)
      .filter((message) => matchesMessageConditions(message, conditions, files))
      .slice(0, limit),
    matchCount: ids.length,
  };
}

/** Native's field search as conditions, without the list toggles (those apply to the fetched messages). */
export function fieldSearchConditions(
  fields: MailSearchFieldValues,
): MailSearchFilterCondition[] {
  return buildMailSearchFilters(fields, {
    readState: "all",
    starred: false,
    attachments: false,
  }).conditions;
}

/** Keeps fetched messages in the order the index ranked their ids. */
export function orderByIds<T extends { id: string }>(messages: T[], ids: string[]): T[] {
  const byId = new Map(messages.map((message) => [message.id, message]));
  return ids.flatMap((id) => {
    const message = byId.get(id);
    return message ? [message] : [];
  });
}
