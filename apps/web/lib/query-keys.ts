import {
  CATEGORY_DELETE_MUTATION_KEY,
  EVENT_TRASH_QUERY_KEY,
  SETTINGS_QUERY_KEY,
} from "@workspace/calendar-core";

/** TanStack Query keys for web-only domains; cross-platform keys live in @workspace/calendar-core and mail keys in ./mail/mail-query-keys. */
export const webQueryKeys = {
  authStatus: (userId: string | null, sessionId: string | null) => ["auth-status", userId, sessionId] as const,
  settings: (userId: string | null) => [...SETTINGS_QUERY_KEY, userId] as const,
  passkeys: () => ["passkeys"] as const,
  categoryDelete: () => CATEGORY_DELETE_MUTATION_KEY,
  eventTrash: () => EVENT_TRASH_QUERY_KEY,
  eventDetail: (eventId: string | null) =>
    ["events", "detail", eventId] as const,
  /** Under "events" so every event change refreshes it. */
  upcomingEvents: (userId: string | null) => ["events", "upcoming", userId] as const,
  /** A day as "2026-12-10"; under "events" for the same reason. */
  dayEvents: (userId: string | null, day: string | null) => ["events", "day", userId, day] as const,
  unifiedSearchCalendarCorpus: () => ["unified-search", "calendar-corpus"] as const,
  unifiedSearchMailCorpus: () => ["unified-search", "mail-corpus"] as const,
} as const;
