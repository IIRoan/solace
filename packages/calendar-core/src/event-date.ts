// repo-rules-allow timezone-safe-calendar-code: format only renders documented wall-clock picker dates (formatPickerDate), never UTC event instants.
import { addDays, differenceInCalendarDays, format } from "date-fns";

import type { CalendarEvent } from "./types";
import {
  eventOverlapsZonedCalendarDay,
  formatInUserTimezone,
  getInclusiveCalendarDayRange,
  isSamePickerDay,
  pickerDateToAllDayUtcRange,
  resolveTimezone,
  spansMultipleCalendarDays,
  utcToPickerDate,
} from "./timezone";

export type EventDateInput = Pick<CalendarEvent, "allDay" | "timezone"> & {
  start: Date | string;
  end: Date | string;
};

/** Format a picker calendar day using its local date components (not as a UTC instant). */
export function formatPickerDate(pickerDate: Date, pattern: string): string {
  return format(pickerDate, pattern);
}

/** Inclusive picker days covered by an event; all-day dates stay in the timezone they were saved in. */
export function getEventCalendarDayRange(
  event: EventDateInput,
  timezone?: string | null,
): { firstDay: Date; lastDay: Date } {
  return getInclusiveCalendarDayRange(
    new Date(event.start),
    new Date(event.end),
    resolveTimezone(timezone ?? event.timezone),
    { allDay: event.allDay === true, eventTimezone: event.timezone },
  );
}

export function eventSpansMultipleCalendarDays(
  event: EventDateInput,
  timezone?: string | null,
): boolean {
  const { firstDay, lastDay } = getEventCalendarDayRange(event, timezone);
  return !isSamePickerDay(firstDay, lastDay);
}

/** Re-encodes an all-day event to start on `targetDay`, keeping its day count, in the viewer's timezone. */
export function moveAllDayEventToDay(
  event: EventDateInput,
  targetDay: Date,
  timezone?: string | null,
): { start: Date; end: Date } {
  const { firstDay, lastDay } = getEventCalendarDayRange(event, timezone);
  const dayCount = differenceInCalendarDays(lastDay, firstDay);

  return pickerDateToAllDayUtcRange(
    targetDay,
    addDays(targetDay, dayCount),
    resolveTimezone(timezone ?? event.timezone),
  );
}

/** Map stored UTC instants to picker days for editor forms. */
export function getEventPickerDateRange(
  event: EventDateInput,
  timezone?: string | null,
): { startDate: Date; endDate: Date } {
  const resolvedTimezone = resolveTimezone(timezone ?? event.timezone);
  const start = new Date(event.start);
  const end = new Date(event.end);

  if (event.allDay) {
    const { firstDay, lastDay } = getEventCalendarDayRange(
      event,
      resolvedTimezone,
    );
    return { startDate: firstDay, endDate: lastDay };
  }

  return {
    startDate: utcToPickerDate(start, resolvedTimezone),
    endDate: utcToPickerDate(end, resolvedTimezone),
  };
}

/** The day line of an opened event: "Thursday 3 December" or "Thu 3 Dec – Sat 5 Dec", with the year only outside this one. */
export function formatEventDayLine(
  startDate: Date,
  endDate: Date,
  today: Date,
): string {
  const thisYear = today.getFullYear();
  const line = (date: Date, pattern: string) =>
    formatPickerDate(
      date,
      date.getFullYear() === thisYear ? pattern : `${pattern} yyyy`,
    );
  return isSamePickerDay(startDate, endDate)
    ? line(startDate, "EEEE d MMMM")
    : `${line(startDate, "EEE d MMM")} – ${line(endDate, "EEE d MMM")}`;
}

/** Compact inclusive range for multi-day chips, e.g. "Aug 26 – Aug 28". */
export function formatEventSpanLabel(
  event: EventDateInput,
  timezone?: string | null,
): string {
  const { startDate, endDate } = getEventPickerDateRange(event, timezone);
  if (isSamePickerDay(startDate, endDate)) {
    return formatPickerDate(startDate, "MMM d");
  }

  if (startDate.getFullYear() === endDate.getFullYear()) {
    return `${formatPickerDate(startDate, "MMM d")} – ${formatPickerDate(endDate, "MMM d")}`;
  }

  return `${formatPickerDate(startDate, "MMM d, yyyy")} – ${formatPickerDate(endDate, "MMM d, yyyy")}`;
}

export function formatEventCalendarDate(
  event: EventDateInput,
  timezone?: string | null,
  pattern = "EEEE, MMMM d, yyyy",
): string {
  const resolvedTimezone = resolveTimezone(timezone ?? event.timezone);

  if (event.allDay) {
    const { firstDay } = getEventCalendarDayRange(event, resolvedTimezone);
    return formatPickerDate(firstDay, pattern);
  }

  return formatInUserTimezone(new Date(event.start), resolvedTimezone, pattern);
}

export function eventOverlapsCalendarDay(
  event: EventDateInput,
  calendarDay: Date,
  timezone?: string | null,
): boolean {
  const resolvedTimezone = resolveTimezone(timezone ?? event.timezone);

  return eventOverlapsZonedCalendarDay(
    new Date(event.start),
    new Date(event.end),
    calendarDay,
    resolvedTimezone,
    { allDay: event.allDay === true, eventTimezone: event.timezone },
  );
}

export type TimedTimelineEventsOptions = {
  excludeMultiDay?: boolean;
};

export function getTimedTimelineEventsForDay<T extends EventDateInput>(
  events: T[],
  day: Date,
  timezone?: string | null,
  options?: TimedTimelineEventsOptions,
): T[] {
  const resolvedTimezone = resolveTimezone(timezone);

  return events.filter((event) => {
    if (event.allDay) return false;

    if (
      options?.excludeMultiDay &&
      spansMultipleCalendarDays(
        new Date(event.start),
        new Date(event.end),
        resolvedTimezone,
        { allDay: false },
      )
    ) {
      return false;
    }

    return eventOverlapsZonedCalendarDay(
      new Date(event.start),
      new Date(event.end),
      day,
      resolvedTimezone,
    );
  });
}
