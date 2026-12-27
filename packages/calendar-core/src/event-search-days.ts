import { RecurrenceEngine } from "@workspace/calendar-ics/recurrence";

import { formatPickerDate, getEventPickerDateRange } from "./event-date";
import { formatCalendarDayKey, utcToPickerDate, wallClockToUtc } from "./timezone";
import type { CalendarEvent } from "./types";

export interface EventSearchDayItem<T> {
  result: T;
  /** The occurrence shown: a series' next one from today, or its first when none is left. */
  start: Date;
  end: Date;
}

export interface EventSearchDay<T> {
  key: string;
  /** "Today · Fri 4 Dec" or "Thu 10 Dec", with the year outside this one. */
  label: string;
  past: boolean;
  items: EventSearchDayItem<T>[];
}

const DAY_MS = 86_400_000;
const NEXT_OCCURRENCE_WINDOW_MS = 400 * DAY_MS;
const RELATIVE_DAYS: Record<number, string> = { [-1]: "Yesterday", 0: "Today", 1: "Tomorrow" };

function dayNumber(pickerDay: Date): number {
  return Date.UTC(pickerDay.getFullYear(), pickerDay.getMonth(), pickerDay.getDate()) / DAY_MS;
}

function nextOccurrence(event: CalendarEvent, from: Date): { start: Date; end: Date } {
  const start = new Date(event.start);
  const end = new Date(event.end);
  if (!event.recurrence) return { start, end };
  const [next] = RecurrenceEngine.generateInstances(
    { id: event.id, start, end, recurrence: event.recurrence },
    from,
    new Date(from.getTime() + NEXT_OCCURRENCE_WINDOW_MS),
    // A deleted date is gone and a moved one is an event of its own.
    event.recurrenceExceptions?.map(({ exceptionDate, type }) => ({
      exceptionDate: new Date(exceptionDate),
      type: type === "modified" ? "modified" : "deleted",
    })),
  );
  if (!next) return { start, end };
  return { start: next.date, end: new Date(next.date.getTime() + end.getTime() - start.getTime()) };
}

function dayLabel(day: Date, today: Date): string {
  const date = formatPickerDate(day, day.getFullYear() === today.getFullYear() ? "EEE d MMM" : "EEE d MMM yyyy");
  const relative = RELATIVE_DAYS[dayNumber(day) - dayNumber(today)];
  return relative ? `${relative} · ${date}` : date;
}

/** Found events by the day they happen in the account's time zone: coming days from today on, then past days going back. */
export function groupEventSearchResultsByDay<T extends { event: CalendarEvent }>(
  results: readonly T[],
  now: Date,
  timezone: string,
): EventSearchDay<T>[] {
  const today = utcToPickerDate(now, timezone);
  const todayStart = wallClockToUtc(today, 0, 0, timezone);
  const placed = results.map((result) => {
    const occurrence = nextOccurrence(result.event, todayStart);
    const { startDate, endDate } = getEventPickerDateRange({ ...result.event, ...occurrence }, timezone);
    const past = dayNumber(endDate) < dayNumber(today);
    // An event already under way counts as today's.
    const day = past || dayNumber(startDate) >= dayNumber(today) ? startDate : today;
    return { item: { result, ...occurrence }, day, past };
  });
  placed.sort((left, right) => {
    if (left.past !== right.past) return left.past ? 1 : -1;
    const order = left.item.start.getTime() - right.item.start.getTime();
    return left.past ? -order : order;
  });

  const days: EventSearchDay<T>[] = [];
  for (const { item, day, past } of placed) {
    const key = formatCalendarDayKey(day);
    const last = days[days.length - 1];
    if (last?.key === key) last.items.push(item);
    else days.push({ key, label: dayLabel(day, today), past, items: [item] });
  }
  return days;
}
