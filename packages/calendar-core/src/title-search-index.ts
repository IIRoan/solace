import type { PrivateSearchCoverage } from "./private-search-coverage";
import {
  normalizeSearchText,
  tokenizeSearchQuery,
} from "./mail-search-relevance";
import { isBodyOnlyMatch, mailBodySnippet } from "./mail-body-index";
import {
  filterEventsBySearchOperators,
  type CalendarSearchContext,
} from "./calendar-search-filter";
import type { ParsedSearchQuery } from "./search-query";
import type { CalendarEvent } from "./types";
import type {
  UnifiedCalendarSearchResult,
  UnifiedMailSearchResult,
  UnifiedSearchEncryptionStatus,
  UnifiedSearchResult,
  UnifiedSearchSource,
} from "./search-types";

/** Matches the E2EE placeholder so locked ciphertext is never indexed as a title. */
export const LOCKED_EVENT_TITLE = "Encrypted event";

export type TitleIndexMailSource = {
  id: string;
  subject?: string | null;
  preview?: string | null;
  from?: Array<{ name?: string | null; email?: string | null }> | null;
  to?: Array<{ name?: string | null; email?: string | null }> | null;
  receivedAt?: string | null;
  threadId?: string | null;
  mailboxIds?: Record<string, boolean> | null;
};

export type TitleIndexDocument = {
  id: string;
  source: UnifiedSearchSource;
  title: string;
  subtitle?: string;
  timestamp?: string;
  eventId?: string;
  calendarId?: string;
  messageId?: string;
  threadId?: string;
  mailboxIds?: string[];
  from?: string;
  to?: string;
  /** Decrypted message text excerpt; an empty string means indexed with nothing to match. */
  body?: string;
  /** Whether the message holds a file, read together with its body. */
  hasFile?: boolean;
  encryptionStatus: UnifiedSearchEncryptionStatus;
};

export type TitleIndexHit = {
  document: TitleIndexDocument;
  score: number;
  matchedFields: string[];
  snippet?: string;
};

export type TitleIndexShardPayload = {
  documents: TitleIndexDocument[];
  indexedAt: string;
  coverage?: PrivateSearchCoverage;
};

const PREFIX_MATCH_WEIGHT = 0.75;

function formatMailFromLabel(
  from: TitleIndexMailSource["from"],
): string | undefined {
  const first = from?.[0];
  if (!first) return undefined;
  if (first.name && first.email) return `${first.name} <${first.email}>`;
  return first.name ?? first.email ?? undefined;
}

function formatMailRecipients(
  to: TitleIndexMailSource["to"],
): string | undefined {
  const labels = (to ?? []).flatMap((recipient) =>
    [recipient.name, recipient.email].filter((part): part is string => Boolean(part)),
  );
  return labels.length > 0 ? labels.join(" ") : undefined;
}

function toIsoTimestamp(value: Date | string | undefined): string | undefined {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

function calendarEncryptionStatus(
  event: CalendarEvent,
): UnifiedSearchEncryptionStatus {
  return event.encryptionState === "encrypted" ? "encrypted-indexed" : "plaintext";
}

function scoreText(
  value: string,
  queryTokens: string[],
  phrase: string,
  weight: number,
): number {
  const normalizedValue = normalizeSearchText(value);
  if (!normalizedValue) return 0;

  const spaced = ` ${normalizedValue} `;
  let exact = 0;
  let prefix = 0;
  for (const token of queryTokens) {
    if (spaced.includes(` ${token} `)) exact += 1;
    // Past the exact test, a word that starts with the token is longer than it.
    else if (spaced.includes(` ${token}`)) prefix += 1;
  }

  if (exact + prefix === 0) return 0;

  let score = exact * weight + prefix * weight * PREFIX_MATCH_WEIGHT;
  if (exact + prefix === queryTokens.length) score += weight;
  if (phrase && normalizedValue.includes(phrase)) score += weight * 2;
  if (phrase && normalizedValue === phrase) score += weight * 5;
  return score;
}

export function calendarTitleDocuments(events: CalendarEvent[]): TitleIndexDocument[] {
  return events.flatMap((event) => {
    const document = eventToTitleIndexDocument(event);
    return document ? [document] : [];
  });
}

export function eventToTitleIndexDocument(
  event: CalendarEvent,
): TitleIndexDocument | null {
  const title = event.title?.trim() ?? "";
  if (!title || title === LOCKED_EVENT_TITLE) return null;

  return {
    id: `calendar:${event.id}`,
    source: "calendar",
    title,
    subtitle: event.location?.trim() || undefined,
    timestamp: toIsoTimestamp(event.start),
    eventId: event.id,
    calendarId: event.calendarId,
    encryptionStatus: calendarEncryptionStatus(event),
  };
}

export function mailToTitleIndexDocument(
  message: TitleIndexMailSource,
): TitleIndexDocument {
  const from = formatMailFromLabel(message.from);
  const title = message.subject?.trim() || "(no subject)";

  return {
    id: `mail:${message.id}`,
    source: "mail",
    title,
    subtitle: from ?? message.preview?.trim() ?? undefined,
    timestamp: message.receivedAt ?? undefined,
    messageId: message.id,
    threadId: message.threadId ?? undefined,
    mailboxIds: Object.keys(message.mailboxIds ?? {}),
    from,
    to: formatMailRecipients(message.to),
    encryptionStatus: "plaintext",
  };
}

function scoreDocument(
  document: TitleIndexDocument,
  queryTokens: string[],
  phrase: string,
): TitleIndexHit | null {
  if (queryTokens.length === 0) return null;

  const matchedFields: string[] = [];
  let score = 0;

  const titleScore = scoreText(document.title, queryTokens, phrase, 8);
  if (titleScore > 0) {
    matchedFields.push("title");
    score += titleScore;
  }

  if (document.subtitle) {
    const subtitleScore = scoreText(document.subtitle, queryTokens, phrase, 4);
    if (subtitleScore > 0) {
      matchedFields.push("subtitle");
      score += subtitleScore;
    }
  }

  if (document.from && document.from !== document.subtitle) {
    const fromScore = scoreText(document.from, queryTokens, phrase, 5);
    if (fromScore > 0) {
      matchedFields.push("from");
      score += fromScore;
    }
  }

  if (document.to) {
    const toScore = scoreText(document.to, queryTokens, phrase, 3);
    if (toScore > 0) {
      matchedFields.push("to");
      score += toScore;
    }
  }

  let bodySnippet: string | undefined;
  if (document.body) {
    const bodyScore = scoreText(document.body, queryTokens, phrase, 2);
    if (bodyScore > 0) {
      matchedFields.push("body");
      score += bodyScore;
      bodySnippet = mailBodySnippet(document.body, queryTokens);
    }
  }

  if (score <= 0) return null;

  const bodyOnly = isBodyOnlyMatch(matchedFields);
  return {
    document,
    score,
    matchedFields,
    snippet: bodyOnly ? (bodySnippet ?? document.subtitle) : document.subtitle,
  };
}

export function scoreTitleIndexDocument(
  document: TitleIndexDocument,
  query: string,
): TitleIndexHit | null {
  return scoreDocument(
    document,
    tokenizeSearchQuery(query),
    normalizeSearchText(query),
  );
}

function rankTitleIndexHits(hits: TitleIndexHit[], limit: number): TitleIndexHit[] {
  return hits
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      return (right.document.timestamp ?? "").localeCompare(
        left.document.timestamp ?? "",
      );
    })
    .slice(0, Math.max(limit, 0));
}

function scoreTitleIndexDocuments(
  documents: TitleIndexDocument[],
  query: string,
): TitleIndexHit[] {
  const queryTokens = tokenizeSearchQuery(query);
  const phrase = normalizeSearchText(query);
  return documents.flatMap((document) => {
    const scored = scoreDocument(document, queryTokens, phrase);
    return scored ? [scored] : [];
  });
}

export function searchTitleIndex(
  documents: TitleIndexDocument[],
  query: string,
  limit: number,
): TitleIndexHit[] {
  return rankTitleIndexHits(scoreTitleIndexDocuments(documents, query), limit);
}

function containsPhrases(event: CalendarEvent, phrases: string[]): boolean {
  if (phrases.length === 0) return true;
  const fields = [event.title, event.location, event.description].map((value) =>
    normalizeSearchText(value ?? ""),
  );
  return phrases.every((phrase) => fields.some((field) => field.includes(phrase)));
}

/** Filters and scores decrypted events in memory like index documents, descriptions included, so search words never leave the device. */
export function searchCalendarEvents(
  events: CalendarEvent[],
  query: ParsedSearchQuery,
  limit: number,
  context?: CalendarSearchContext,
): UnifiedCalendarSearchResult[] {
  const text = query.terms.join(" ");
  if (!text && query.operators.length === 0) return [];
  const filtered = filterEventsBySearchOperators(events, query.operators, context);
  const phrases = query.terms
    .filter((term) => /\s/.test(term))
    .map(normalizeSearchText);
  const eventsById = new Map(filtered.map((event) => [event.id, event]));
  const documents = filtered.flatMap((event) => {
    const document = eventToTitleIndexDocument(event);
    const description = event.description?.trim();
    if (!document || !containsPhrases(event, phrases)) return [];
    return [description ? { ...document, body: description } : document];
  });
  const hits = text
    ? scoreTitleIndexDocuments(documents, text)
    : documents.map((document): TitleIndexHit => ({
        document,
        score: 1,
        matchedFields: [],
        snippet: document.subtitle,
      }));
  return rankTitleIndexHits(hits, limit).flatMap((hit) => {
    const result = titleHitToUnifiedResult(hit);
    const event = eventsById.get(hit.document.eventId ?? "");
    return result.source === "calendar" && event ? [{ ...result, event }] : [];
  });
}

function stubCalendarEvent(document: TitleIndexDocument): CalendarEvent {
  const start = document.timestamp ? new Date(document.timestamp) : new Date(0);
  return {
    id: document.eventId ?? document.id.replace(/^calendar:/, ""),
    title: document.title,
    location: document.subtitle ?? null,
    start,
    end: start,
    calendarId: document.calendarId ?? "",
    userId: "",
    createdAt: start,
    updatedAt: start,
    encryptionState:
      document.encryptionStatus === "encrypted-indexed" ? "encrypted" : "plaintext",
  };
}

export function titleHitToUnifiedResult<TMessage = unknown>(
  hit: TitleIndexHit,
  messageFactory?: (document: TitleIndexDocument) => TMessage,
): UnifiedSearchResult<TMessage> {
  const { document, score, matchedFields, snippet } = hit;

  if (document.source === "calendar") {
    const event = stubCalendarEvent(document);
    const result: UnifiedCalendarSearchResult = {
      id: document.id,
      source: "calendar",
      eventId: event.id,
      title: document.title,
      snippet,
      timestamp: document.timestamp,
      score,
      encryptionStatus: document.encryptionStatus,
      matchedFields,
      event,
    };
    return result;
  }

  const messageId = document.messageId ?? document.id.replace(/^mail:/, "");
  const result: UnifiedMailSearchResult<TMessage> = {
    id: document.id,
    source: "mail",
    messageId,
    threadId: document.threadId,
    mailboxIds: document.mailboxIds,
    title: document.title,
    snippet,
    timestamp: document.timestamp,
    score,
    encryptionStatus: document.encryptionStatus,
    matchedFields,
    from: document.from,
    message: messageFactory
      ? messageFactory(document)
      : ({
          id: messageId,
          subject: document.title,
          threadId: document.threadId,
          receivedAt: document.timestamp,
          mailboxIds: Object.fromEntries(
            (document.mailboxIds ?? []).map((id) => [id, true]),
          ),
        } as TMessage),
  };
  return result;
}

export function mergeUnifiedSearchResults<TMessage = unknown>(
  groups: Array<Iterable<UnifiedSearchResult<TMessage>>>,
  limit: number,
): UnifiedSearchResult<TMessage>[] {
  const byId = new Map<string, UnifiedSearchResult<TMessage>>();

  for (const group of groups) {
    for (const result of group) {
      const existing = byId.get(result.id);
      if (!existing || result.score > existing.score) {
        byId.set(result.id, result);
      }
    }
  }

  return Array.from(byId.values())
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      return (right.timestamp ?? "").localeCompare(left.timestamp ?? "");
    })
    .slice(0, Math.max(limit, 0));
}
