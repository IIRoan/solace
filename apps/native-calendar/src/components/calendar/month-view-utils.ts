import { addMonths } from "date-fns";
import {
  formatCalendarMonthKey,
  getMonthGridWeeks,
  groupEventsByCalendarDay,
  formatClockTime,
  formatPickerDate,
  getEventCalendarDayRange,
  isSamePickerDay,
  resolveTimezone,
  type DecoratedCalendarEvent,
  type TimeFormat,
} from "@workspace/calendar-core";

export function buildMonthPages(
  center: Date,
  radius: number,
  events: readonly DecoratedCalendarEvent[],
  weekStartDay: number,
  timezone: string,
) {
  const pages = Array.from({ length: 2 * radius + 1 }, (_, index) => {
    const monthDate = addMonths(center, index - radius);
    return {
      key: formatCalendarMonthKey(monthDate),
      monthDate,
      weeks: getMonthGridWeeks(monthDate, weekStartDay),
    };
  });
  const firstDay = pages[0]?.weeks[0]?.[0] ?? center;
  const lastDay = pages.at(-1)?.weeks.at(-1)?.at(-1) ?? center;
  const eventsByDay = groupEventsByCalendarDay(events, { firstDay, lastDay }, timezone);
  return pages.map((page) => ({ ...page, eventsByDay }));
}

export const MONTH_DAY_NUMBER_HEIGHT = 26;
export const MONTH_CHIP_HEIGHT = 16;
export const MONTH_CHIP_GAP = 2;

/** Chip rows that fit under the day number for a measured cell height; larger text makes both taller. */
export function getMonthChipCapacity(cellHeight: number, textScale = 1): number {
  const chipHeight = MONTH_CHIP_HEIGHT * textScale;
  const available = cellHeight - MONTH_DAY_NUMBER_HEIGHT * textScale - MONTH_CHIP_GAP;
  if (available < chipHeight) return 0;
  return Math.floor(
    (available + MONTH_CHIP_GAP) / (chipHeight + MONTH_CHIP_GAP),
  );
}

/** A day cell as a screen reader says it, e.g. "Tuesday 22 December, today, 3 events". */
export function describeMonthDay(
  day: Date,
  isToday: boolean,
  eventCount: number,
): string {
  return [
    formatPickerDate(day, "EEEE d MMMM"),
    isToday ? "today" : null,
    eventCount === 0 ? "no events" : eventCount === 1 ? "1 event" : `${eventCount} events`,
  ]
    .filter(Boolean)
    .join(", ");
}

/** Chips to render plus the "+N more" overflow; the last capacity slot holds the overflow label. */
export function getMonthDayChipLayout<T>(
  events: readonly T[],
  capacity: number,
): { visible: T[]; hiddenCount: number } {
  const cap = Math.max(0, Math.floor(capacity));
  if (events.length <= cap) {
    return { visible: [...events], hiddenCount: 0 };
  }
  const shown = Math.max(0, cap - 1);
  return { visible: events.slice(0, shown), hiddenCount: events.length - shown };
}

/** Leading time on a month chip: only the event's first day shows its wall-clock start. */
export function formatMonthChipTime(
  event: DecoratedCalendarEvent,
  cellDay: Date,
  timeFormat: TimeFormat,
  timezone?: string | null,
): string {
  if (event.allDay) return "";
  const resolvedTimezone = resolveTimezone(timezone ?? event.timezone);
  const { firstDay } = getEventCalendarDayRange(event, resolvedTimezone);
  if (!isSamePickerDay(firstDay, cellDay)) {
    return "";
  }
  return formatClockTime(new Date(event.start), resolvedTimezone, timeFormat);
}
