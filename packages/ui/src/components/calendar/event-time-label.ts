import {
  clockTimePattern,
  formatClockTime,
  formatClockTimeRange,
  formatEventSpanLabel,
  formatInUserTimezone,
  isCancelledCalendarEvent,
  resolveTimezone,
  spansMultipleCalendarDays,
  type TimeFormat,
} from "@workspace/calendar-core";
import { formatInTimeZone } from "date-fns-tz";

import type { CalendarEvent } from "./types";

/** Screen readers get the title, the date and full time, and the cancelled state that grid chips show only by position, truncation or strikethrough. */
export function formatEventAccessibleLabel(
  event: CalendarEvent,
  timeFormat: TimeFormat,
  timezone?: string,
): string {
  const zone = resolveTimezone(timezone);
  const start = new Date(event.start);
  const end = new Date(event.end);
  const dateTimePattern = `MMM d, ${clockTimePattern(timeFormat)}`;
  let when = `${formatInUserTimezone(start, zone, "EEEE, MMMM d")}, ${formatClockTimeRange(start, end, zone, timeFormat)}`;
  if (event.allDay) {
    when = `All day, ${formatEventSpanLabel(event, zone)}`;
  } else if (spansMultipleCalendarDays(start, end, zone)) {
    when = `${formatInUserTimezone(start, zone, dateTimePattern)} – ${formatInUserTimezone(end, zone, dateTimePattern)}`;
  }
  const parts = [event.title || "Untitled event", when];
  if (isCancelledCalendarEvent(event)) parts.push("cancelled");
  return parts.join(", ");
}

/** A short clock label for chips: "18:00", or "6pm" and "6:30pm" on a 12-hour clock. */
export function formatChipTime(date: Date, timeFormat: TimeFormat, timezone?: string): string {
  const zone = resolveTimezone(timezone);
  if (timeFormat === "24h") return formatClockTime(date, zone, timeFormat);
  const pattern = formatInTimeZone(date, zone, "m") === "0" ? "ha" : "h:mma";
  return formatInTimeZone(date, zone, pattern).toLowerCase();
}
