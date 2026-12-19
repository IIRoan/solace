import type { CreateEventRequest } from "@workspace/calendar-core";
import {
  applyHiddenEventOptionalSections,
  formatWallClockTime,
  parseCalendarDayKey,
  pickerDateAndTimeToUtc,
  pickerDateToAllDayUtcRange,
  resolveTimezone,
  toLocalISOString,
  utcToPickerDate,
  validateEventData,
} from "@workspace/calendar-core";

/** Parse a calendar day from create-event route/sheet params. */
export function parseCreateEventCalendarDay(
  value: string,
  timezone?: string,
): Date | null {
  const calendarDay = parseCalendarDayKey(value.slice(0, 10));
  if (calendarDay) {
    return calendarDay;
  }

  const instant = new Date(value);
  if (isNaN(instant.getTime())) {
    return null;
  }

  return utcToPickerDate(instant, resolveTimezone(timezone));
}

export function toTimezonePickerISOString(date: Date, timezone?: string): string {
  const resolvedTimezone = resolveTimezone(timezone);
  const pickerDate = utcToPickerDate(date, resolvedTimezone);
  return `${toLocalISOString(pickerDate).slice(0, 10)}T${formatWallClockTime(
    date,
    resolvedTimezone,
  )}`;
}

export function pickerISOStringToUtc(value: string, timezone?: string): Date {
  const resolvedTimezone = resolveTimezone(timezone);
  const [datePart = "", timePart = "00:00"] = value.split("T");
  const [year = 0, month = 1, day = 1] = datePart.split("-").map(Number);
  return pickerDateAndTimeToUtc(
    new Date(year, month - 1, day),
    timePart,
    resolvedTimezone,
  );
}

/** Wall-clock date and time of a picker string as a local Date, for display and pickers only. */
export function pickerISOStringToWallClock(value: string): Date {
  const [datePart = "", timePart = "00:00"] = value.split("T");
  const [year = 0, month = 1, day = 1] = datePart.split("-").map(Number);
  const [hours = 0, minutes = 0] = timePart.split(":").map(Number);
  return new Date(year, month - 1, day, hours, minutes);
}

function pickerISOStringToCalendarDay(value: string): Date {
  const [datePart = ""] = value.split("T");
  const [year = 0, month = 1, day = 1] = datePart.split("-").map(Number);
  return new Date(year, month - 1, day);
}

export function setPickerDatePart(
  value: string,
  date: Date,
  timezone?: string,
): string {
  const currentUtc = pickerISOStringToUtc(value, timezone);
  const time = formatWallClockTime(currentUtc, resolveTimezone(timezone));
  return `${toLocalISOString(date).slice(0, 10)}T${time}`;
}

export function setPickerTimePart(value: string, time: Date): string {
  const [datePart = ""] = value.split("T");
  const hours = String(time.getHours()).padStart(2, "0");
  const minutes = String(time.getMinutes()).padStart(2, "0");
  return `${datePart}T${hours}:${minutes}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DURATION_MS = 60 * 60 * 1000;

function pickerDayNumber(value: string): number {
  const [year = 0, month = 1, day = 1] = (value.split("T")[0] ?? "")
    .split("-")
    .map(Number);
  return Date.UTC(year, month - 1, day) / DAY_MS;
}

/** Move the end so the event keeps its length when the start changes; all-day events keep their day span. */
export function shiftEndWithStart(
  previousStart: string,
  nextStart: string,
  end: string,
  allDay: boolean,
  timezone?: string,
): string {
  if (allDay) {
    const span = Math.max(0, pickerDayNumber(end) - pickerDayNumber(previousStart));
    const endDay = new Date((pickerDayNumber(nextStart) + span) * DAY_MS);
    const datePart = endDay.toISOString().slice(0, 10);
    return `${datePart}T${end.split("T")[1] ?? "00:00"}`;
  }
  const resolvedTimezone = resolveTimezone(timezone);
  const duration =
    pickerISOStringToUtc(end, resolvedTimezone).getTime() -
    pickerISOStringToUtc(previousStart, resolvedTimezone).getTime();
  const nextEnd = new Date(
    pickerISOStringToUtc(nextStart, resolvedTimezone).getTime() +
      (duration > 0 ? duration : DEFAULT_DURATION_MS),
  );
  return toTimezonePickerISOString(nextEnd, resolvedTimezone);
}

/** Map a validation error message to its field, or null when it belongs to none. */
export function mapErrorToField(error: string): string | null {
  const lower = error.toLowerCase();
  if (lower.includes("title")) return "title";
  if (lower.includes("calendar")) return "calendarId";
  if (lower.includes("description")) return "description";
  if (lower.includes("location")) return "location";
  if (lower.includes("end time") || lower.includes("start")) return "end";
  if (lower.includes("color")) return "color";
  if (lower.includes("participant")) return "participants";
  return null;
}

export function buildEventRequest(fields: {
  title: string;
  start: string;
  end: string;
  calendarId: string;
  allDay: boolean;
  location: string;
  description: string;
  color?: string;
  categoryId?: string;
  recurrence?: string | null;
  reminder?: number;
  participants?: CreateEventRequest["participants"];
  timezone?: string;
  visibleOptionalSections?: {
    location?: boolean;
    description?: boolean;
    recurrence?: boolean;
    notifications?: boolean;
    participants?: boolean;
  };
}): CreateEventRequest {
  const resolvedTimezone = resolveTimezone(fields.timezone);
  const optionalFields = applyHiddenEventOptionalSections(
    {
      description: fields.description,
      location: fields.location,
      participants: fields.participants,
      recurrence: fields.recurrence ?? null,
      reminder: fields.reminder,
    },
    fields.visibleOptionalSections ?? {},
  );
  const { start, end } = fields.allDay
    ? pickerDateToAllDayUtcRange(
      pickerISOStringToCalendarDay(fields.start),
      pickerISOStringToCalendarDay(fields.end),
      resolvedTimezone,
    )
    : {
      start: pickerISOStringToUtc(fields.start, resolvedTimezone),
      end: pickerISOStringToUtc(fields.end, resolvedTimezone),
    };

  return {
    title: fields.title.trim(),
    start: start.toISOString(),
    end: end.toISOString(),
    calendarId: fields.calendarId,
    allDay: fields.allDay,
    timezone: resolvedTimezone,
    location: optionalFields.location?.trim() ?? "",
    description: optionalFields.description?.trim() ?? "",
    ...(fields.color ? { color: fields.color } : {}),
    ...(fields.categoryId !== undefined ? { categoryId: fields.categoryId } : {}),
    recurrence: optionalFields.recurrence || "",
    reminder:
      optionalFields.reminder && optionalFields.reminder > 0
        ? optionalFields.reminder
        : 0,
    participants: optionalFields.participants ?? [],
  };
}

/** Split validation errors into `{ fieldErrors, generalErrors }`. */
export function validateForm(data: CreateEventRequest): {
  fieldErrors: Record<string, string>;
  generalErrors: string[];
} {
  const errors = validateEventData(data);
  const fieldErrors: Record<string, string> = {};
  const generalErrors: string[] = [];

  for (const err of errors) {
    const field = mapErrorToField(err);
    if (field) {
      fieldErrors[field] = err;
    } else {
      generalErrors.push(err);
    }
  }

  return { fieldErrors, generalErrors };
}
