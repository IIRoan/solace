import { formatPickerDate } from "./event-date";
import {
  formatCalendarDayKey,
  formatCalendarWeekKey,
  formatInstantCalendarDayKey,
  parseCalendarDayKey,
} from "./timezone";

/** The day heading a message sits under in the mail list, counted in the account's time zone. */
export function mailListDayLabel(
  receivedAt: string | null | undefined,
  now: Date,
  timezone?: string | null,
  weekStartDay = 1,
): string {
  return createMailListDayLabeler(now, timezone, weekStartDay)(receivedAt);
}

export function createMailListDayLabeler(now: Date, timezone?: string | null, weekStartDay = 1) {
  const todayKey = formatInstantCalendarDayKey(now, timezone);
  const today = parseCalendarDayKey(todayKey);
  if (!today) return () => "Older";
  const yesterday = formatCalendarDayKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1));
  const week = formatCalendarWeekKey(now, weekStartDay, timezone);
  const labels = new Map<string, string>();

  function label(dayKey: string, instant: Date) {
    if (dayKey >= todayKey) return "Today";
    if (dayKey === yesterday) return "Yesterday";
    const day = parseCalendarDayKey(dayKey);
    if (!day) return "Older";
    if (formatCalendarWeekKey(instant, weekStartDay, timezone) === week) return "Earlier this week";
    if (dayKey.slice(0, 7) === todayKey.slice(0, 7)) return `Earlier in ${formatPickerDate(day, "MMMM")}`;
    return formatPickerDate(day, dayKey.slice(0, 4) === todayKey.slice(0, 4) ? "MMMM" : "MMMM yyyy");
  }

  return (receivedAt: string | null | undefined) => {
    const instant = receivedAt ? new Date(receivedAt) : null;
    if (!instant || Number.isNaN(instant.getTime())) return "Older";
    const key = formatInstantCalendarDayKey(instant, timezone);
    const result = labels.get(key) ?? label(key, instant);
    labels.set(key, result);
    return result;
  };
}
