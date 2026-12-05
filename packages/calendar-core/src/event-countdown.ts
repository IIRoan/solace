import { getCurrentUserInvitationStatus, isCancelledCalendarEvent, type CalendarEvent } from "./types";

const MINUTE_MS = 60_000;
const HOUR_MINUTES = 60;
const COUNTDOWN_LIMIT_HOURS = 12;

function count(amount: number, unit: "minute" | "hour"): string {
  return `${amount} ${unit}${amount === 1 ? "" : "s"}`;
}

/** "in 40 minutes" for an event later today, "now" while it runs, else null so far-off and past events show only their date. */
export function formatEventCountdown(
  start: Date,
  end: Date,
  now: Date,
): string | null {
  if (now >= end) return null;
  if (now >= start) return "now";
  const minutes = Math.ceil((start.getTime() - now.getTime()) / MINUTE_MS);
  if (minutes < HOUR_MINUTES) return `in ${count(minutes, "minute")}`;
  const hours = Math.round(minutes / HOUR_MINUTES);
  return hours <= COUNTDOWN_LIMIT_HOURS ? `in ${count(hours, "hour")}` : null;
}

/** The event to show as next: the one running or starting soonest, leaving out all-day, cancelled and declined ones. */
export function findNextEvent<
  Event extends Pick<CalendarEvent, "start" | "end" | "allDay" | "userId" | "participants" | "isCancelled">,
>(events: readonly Event[], now: Date): Event | null {
  let next: Event | null = null;
  for (const event of events) {
    if (event.allDay || event.end <= now || isCancelledCalendarEvent(event)) continue;
    if (getCurrentUserInvitationStatus(event) === "declined") continue;
    if (!next || event.start < next.start) next = event;
  }
  return next;
}
