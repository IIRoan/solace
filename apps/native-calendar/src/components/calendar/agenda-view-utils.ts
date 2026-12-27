import {
  formatClockTime,
  formatEventSpanLabel,
  formatPickerDate,
  getAgendaEventTimes,
  getEventCalendarDayRange,
  isCancelledCalendarEvent,
  isSamePickerDay,
  resolveTimezone,
  type DecoratedCalendarEvent,
  type TimeFormat,
} from "@workspace/calendar-core";

/** The two time lines of an agenda row, in the user's clock format. */
export function formatAgendaEventTime(
  event: DecoratedCalendarEvent,
  sectionDay: Date,
  timeFormat: TimeFormat,
  timezone?: string | null,
): { start: string; end: string } {
  const resolvedTimezone = resolveTimezone(timezone ?? event.timezone);
  return getAgendaEventTimes(event, sectionDay, resolvedTimezone, (instant) =>
    formatClockTime(instant, resolvedTimezone, timeFormat),
  );
}

/** Secondary line under an agenda row title: span for multi-day events, location otherwise. */
export function formatAgendaEventSubtitle(
  event: DecoratedCalendarEvent,
  timezone?: string | null,
): string | null {
  const resolvedTimezone = resolveTimezone(timezone ?? event.timezone);
  const { firstDay, lastDay } = getEventCalendarDayRange(
    event,
    resolvedTimezone,
  );
  if (!isSamePickerDay(firstDay, lastDay)) {
    return formatEventSpanLabel(event, resolvedTimezone);
  }
  return event.location?.trim() || null;
}

/** When and where, read after the title by a screen reader because a row shows them only by position. */
export function describeAgendaEvent(
  event: DecoratedCalendarEvent,
  sectionDay: Date,
  timeFormat: TimeFormat,
  timezone?: string | null,
): string {
  const { start, end } = formatAgendaEventTime(event, sectionDay, timeFormat, timezone);
  return [
    isCancelledCalendarEvent(event) ? "Cancelled" : null,
    formatPickerDate(sectionDay, "EEEE d MMMM"),
    end === "" ? start : start === "Until" ? `until ${end}` : `${start} to ${end}`,
    formatAgendaEventSubtitle(event, timezone),
  ]
    .filter(Boolean)
    .join(", ");
}

/** Section header labels for an agenda day, e.g. { day: "12", weekday: "Thu", month: "March" }. */
export function formatAgendaSectionHeader(day: Date): {
  day: string;
  weekday: string;
  month: string;
} {
  return {
    day: formatPickerDate(day, "d"),
    weekday: formatPickerDate(day, "EEE"),
    month: formatPickerDate(day, "MMMM"),
  };
}
