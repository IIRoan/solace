import type { Calendar, CreateCalendarRequest } from "./types";
import { isMailInvitationStagingCalendar } from "./mail-invitation-staging";

/** Seeded by the client so their names are encrypted before they reach the server. */
export const DEFAULT_CALENDARS: readonly CreateCalendarRequest[] = [
  { name: "Personal", color: "#10b981", isDefault: true },
  { name: "Work", color: "#3b82f6" },
  { name: "Family", color: "#f43f5e" },
];

export type PartitionedCalendars = {
  ownedCalendars: Calendar[];
  publicCalendars: Calendar[];
  subscribedCalendars: Calendar[];
};

/** Partitions calendars into owned, public holiday, and subscribed groups. */
export function partitionCalendarsByKind(
  calendars: Calendar[],
): PartitionedCalendars {
  const ownedCalendars: Calendar[] = [];
  const publicCalendars: Calendar[] = [];
  const subscribedCalendars: Calendar[] = [];

  for (const calendar of calendars) {
    if (calendar.kind === "owned") {
      if (!isMailInvitationStagingCalendar(calendar)) {
        ownedCalendars.push(calendar);
      }
      continue;
    }

    if (calendar.kind === "public_holiday") {
      publicCalendars.push(calendar);
      continue;
    }

    if (calendar.kind === "subscribed") {
      subscribedCalendars.push(calendar);
    }
  }

  return {
    ownedCalendars,
    publicCalendars,
    subscribedCalendars,
  };
}

/** How fetch words a request that got no answer: Expo and Node, Chrome, Safari, React Native, Firefox. */
const NO_ANSWER =
  /^(fetch failed|failed to fetch|load failed|network request failed|networkerror when)/i;

/** The end of a fallback that already asks for another try. */
/** A closing "Try again." or "Refresh to try again.", which the advice about the connection replaces. */
const TRY_AGAIN = / (?:[A-Z][^.]* t|T)ry again\.?$/;

/** No answer came, because of the connection or a timeout; what the platform says about it is not for people. */
export function isConnectionFailure(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" ||
      error.name === "TimeoutError" ||
      NO_ANSWER.test(error.message))
  );
}

export function getErrorMessage(error: unknown, fallback: string): string {
  if (isConnectionFailure(error)) {
    return /connection/i.test(fallback)
      ? fallback
      : `${fallback.replace(TRY_AGAIN, "").replace(/\.$/, "")}. Check your connection and try again.`;
  }
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) {
      return message;
    }
  }

  return fallback;
}
