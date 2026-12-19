import {
  formatClockTime,
  formatEventCountdown,
  formatInUserTimezone,
  type CalendarEvent,
  type TimeFormat,
} from "@workspace/calendar-core";

/** The part after "Good" in a greeting, from the hour in the account's time zone. */
export function formatTimeOfDay(now: Date, timezone: string): string {
  const hour = Number(formatInUserTimezone(now, timezone, "H"));
  if (hour < 12) return " morning";
  if (hour < 17) return " afternoon";
  return " evening";
}

/** Mail's one line about the next event; `useNextEvent` only finds events within the week, so a weekday is unambiguous. */
export function describeUpNext(event: CalendarEvent, now: Date, timezone: string, timeFormat: TimeFormat): string {
  const title = event.title || "Untitled event";
  if (formatEventCountdown(event.start, event.end, now) === "now") {
    return `${title} is on now, until ${formatClockTime(event.end, timezone, timeFormat)}`;
  }
  const time = formatClockTime(event.start, timezone, timeFormat);
  const sameDay =
    formatInUserTimezone(event.start, timezone, "yyyy-MM-dd") === formatInUserTimezone(now, timezone, "yyyy-MM-dd");
  return `${title} is up next, ${sameDay ? "today" : formatInUserTimezone(event.start, timezone, "EEEE")} at ${time}`;
}
