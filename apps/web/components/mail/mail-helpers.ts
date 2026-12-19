import {
  formatClockTime,
  formatInstantCalendarDayKey,
  formatPickerDate,
  parseCalendarDayKey,
  resolveTimezone,
  type TimeFormat,
} from "@workspace/calendar-core";
export { formatAddress, formatAddressFull } from "@workspace/calendar-core";

export function formatMessageDate(
  receivedAt: string | undefined,
  timeFormat: TimeFormat,
  timezone?: string,
): string {
  if (!receivedAt) return "";
  const date = new Date(receivedAt);
  if (Number.isNaN(date.getTime())) return "";
  const timeZone = resolveTimezone(timezone);
  const dayKey = formatInstantCalendarDayKey(date, timeZone);
  const todayKey = formatInstantCalendarDayKey(new Date(), timeZone);
  if (dayKey === todayKey) {
    return formatClockTime(date, timeZone, timeFormat);
  }
  // One fixed format, not the browser locale's, so every date in the list reads the same way ("29 Sep", "3 Mar 2025").
  const day = parseCalendarDayKey(dayKey);
  if (!day) return "";
  return formatPickerDate(day, dayKey.slice(0, 4) === todayKey.slice(0, 4) ? "d MMM" : "d MMM yyyy");
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
