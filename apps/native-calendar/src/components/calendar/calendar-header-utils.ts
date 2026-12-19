import { formatPickerDate } from "@workspace/calendar-core";

export interface CalendarHeaderTitle {
  month: string;
  /** Null in the current year, which needs no naming. */
  year: string | null;
}

/** Reads device-local fields: both are picker dates, already shifted into the user's timezone. */
export function formatCalendarHeaderTitle(
  date: Date,
  today: Date,
): CalendarHeaderTitle {
  return {
    month: formatPickerDate(date, "MMMM"),
    year: date.getFullYear() === today.getFullYear() ? null : String(date.getFullYear()),
  };
}
