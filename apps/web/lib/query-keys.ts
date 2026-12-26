import {
  EVENT_TRASH_QUERY_KEY,
  EVENTS_QUERY_KEY,
  SETTINGS_QUERY_KEY,
} from "@workspace/calendar-core";

/** TanStack Query keys for web-only domains; cross-platform keys live in @workspace/calendar-core and mail keys in ./mail/mail-query-keys. */
export const webQueryKeys = {
  authStatus: (userId: string | null, sessionId: string | null) => ["auth-status", userId, sessionId] as const,
  settings: (userId: string | null) => [...SETTINGS_QUERY_KEY, userId] as const,
  passkeys: () => ["passkeys"] as const,
  passkeyBridgeAccount: () => ["passkey-bridge", "account"] as const,
  eventTrash: () => EVENT_TRASH_QUERY_KEY,
  monthEvents: (month: string | null, timezone?: string) => {
    if (!month) return [...EVENTS_QUERY_KEY, "none"] as const;
    return timezone
      ? [...EVENTS_QUERY_KEY, month, timezone] as const
      : [...EVENTS_QUERY_KEY, month] as const;
  },
  eventDetail: (eventId: string | null) =>
    [...EVENTS_QUERY_KEY, "detail", eventId] as const,
  /** Under "events" so every event change refreshes it. */
  upcomingEvents: (userId: string | null) => [...EVENTS_QUERY_KEY, "upcoming", userId] as const,
  /** A day as "2026-12-10"; under "events" for the same reason. */
  dayEvents: (userId: string | null, day: string | null) => [...EVENTS_QUERY_KEY, "day", userId, day] as const,
  unifiedSearchCalendarCorpus: (accountId?: string | null) =>
    accountId === undefined
      ? ["unified-search", "calendar-corpus"] as const
      : ["unified-search", "calendar-corpus", accountId] as const,
  unifiedSearchMailCorpus: () => ["unified-search", "mail-corpus"] as const,
} as const;
