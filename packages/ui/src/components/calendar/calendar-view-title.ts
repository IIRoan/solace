import { format, isSameDay, isSameMonth, isSameYear } from "date-fns";
import {
  getAgendaLastDay,
  getWeekCalendarRange,
  utcToPickerDate,
} from "@workspace/calendar-core";

import { getThreeDayCalendarDays } from "./three-day-view-utils";
import type { CalendarView } from "./types";

function formatRange(start: Date, end: Date, now: Date, compact: boolean): string {
  const year = isSameYear(compact ? start : end, now) ? "" : ` ${format(end, "yyyy")}`;
  if (isSameDay(start, end)) return `${format(start, compact ? "EEE d MMM" : "EEEE d MMMM")}${year}`;
  const first = format(start, isSameMonth(start, end) ? "d" : "d MMM");
  return `${first} – ${format(end, "d MMM")}${year}`;
}

/** The period on screen, named by its account-zone days; the year shows only when it is not this one. */
export function getCalendarViewTitle({
  compact = false,
  currentDate,
  now = new Date(),
  timezone,
  view,
  weekStartDay,
}: {
  compact?: boolean;
  currentDate: Date;
  now?: Date;
  timezone: string;
  view: CalendarView;
  weekStartDay: number;
}): string {
  const day = utcToPickerDate(currentDate, timezone);
  const today = utcToPickerDate(now, timezone);

  if (view === "day") return formatRange(day, day, today, compact);
  if (view === "agenda") return formatRange(day, getAgendaLastDay(day), today, compact);
  if (view === "3day") {
    const [start, , end] = getThreeDayCalendarDays(currentDate, timezone);
    return formatRange(start, end, today, compact);
  }
  if (view === "week") {
    const { start, end } = getWeekCalendarRange(currentDate, weekStartDay, timezone);
    return formatRange(start, end, today, compact);
  }
  return format(day, "MMMM yyyy");
}
