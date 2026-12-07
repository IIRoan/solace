export interface CalendarHeaderTitle {
  month: string;
  /** Null in the current year, which needs no naming. */
  year: string | null;
}

/** Reads device-local fields: both are picker dates, already shifted into the user's timezone. */
export function formatCalendarHeaderTitle(
  date: Date,
  today: Date,
  locale = "en-US",
): CalendarHeaderTitle {
  const parts = new Intl.DateTimeFormat(locale, {
    month: "long",
    year: "numeric",
  }).formatToParts(date);

  return {
    month: parts.find((part) => part.type === "month")?.value ?? "",
    year:
      date.getFullYear() === today.getFullYear()
        ? null
        : (parts.find((part) => part.type === "year")?.value ?? null),
  };
}
