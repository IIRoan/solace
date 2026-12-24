// repo-rules-allow timezone-safe-calendar-code: startOfDay normalizes wall-clock picker days, never UTC event instants.
import {
  addDays,
  eachDayOfInterval,
  endOfWeek,
  startOfDay,
  startOfWeek,
} from "date-fns";
import { formatInTimeZone } from "date-fns-tz";

export interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  hours: number;
  minutes: number;
  seconds: number;
}

type DayOfWeek = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export const DEFAULT_CALENDAR_TIMEZONE = "Europe/Amsterdam";

/** IANA zone from this runtime; falls back to the product default when unavailable. */
export function getDeviceTimezone(): string {
  try {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone?.trim();
    if (timezone) {
      // ICU reports "Etc/Unknown" when the host zone is unknown, and Intl rejects it.
      new Intl.DateTimeFormat(undefined, { timeZone: timezone });
      return timezone;
    }
  } catch {
    // Intl can throw for unusual runtimes.
  }
  return DEFAULT_CALENDAR_TIMEZONE;
}

const runtimeTimezones = new Set<string>();

/** Bound the cache because imported zone names can vary in case. */
export function isRuntimeTimezone(timezone: string): boolean {
  if (runtimeTimezones.has(timezone)) return true;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: timezone });
  } catch {
    return false;
  }
  if (runtimeTimezones.size >= 512) runtimeTimezones.clear();
  runtimeTimezones.add(timezone);
  return true;
}

export function resolveTimezone(timezone?: string | null): string {
  const trimmed = timezone?.trim();
  return trimmed && isRuntimeTimezone(trimmed) ? trimmed : DEFAULT_CALENDAR_TIMEZONE;
}


/** True when settings still have the never-edited UTC default and should inherit this device's zone. */
export function shouldSeedAccountTimezone(settings: {
  timezone: string;
  createdAt: Date | string;
  updatedAt: Date | string;
}): boolean {
  if (settings.timezone.trim() !== "UTC") return false;
  const created = new Date(settings.createdAt).getTime();
  const updated = new Date(settings.updatedAt).getTime();
  if (!Number.isFinite(created) || !Number.isFinite(updated)) return false;
  return Math.abs(created - updated) < 1000;
}

/** Device zone to adopt for never-edited default settings, or null when nothing should change. */
export function getAccountTimezoneSeed(settings: {
  timezone: string;
  createdAt: Date | string;
  updatedAt: Date | string;
}): string | null {
  if (!shouldSeedAccountTimezone(settings)) return null;
  const deviceTimezone = getDeviceTimezone();
  return deviceTimezone === settings.timezone ? null : deviceTimezone;
}

/** Zone names that differ only in case are separate keys, so the formatter cache is capped. */
const MAX_ZONED_PARTS_FORMATTERS = 64;
const zonedPartsFormatters = new Map<string, Intl.DateTimeFormat>();

function getZonedPartsFormatter(timezone: string): Intl.DateTimeFormat {
  let formatter = zonedPartsFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
    if (zonedPartsFormatters.size >= MAX_ZONED_PARTS_FORMATTERS) {
      zonedPartsFormatters.clear();
    }
    zonedPartsFormatters.set(timezone, formatter);
  }
  return formatter;
}

function readZonedDateParts(date: Date, timezone: string): ZonedDateParts {
  const parts: ZonedDateParts = {
    year: 0,
    month: 0,
    day: 0,
    hours: 0,
    minutes: 0,
    seconds: 0,
  };

  for (const { type, value } of getZonedPartsFormatter(timezone).formatToParts(date)) {
    if (type === "year") parts.year = Number.parseInt(value, 10);
    else if (type === "month") parts.month = Number.parseInt(value, 10);
    else if (type === "day") parts.day = Number.parseInt(value, 10);
    else if (type === "hour") parts.hours = Number.parseInt(value, 10) % 24;
    else if (type === "minute") parts.minutes = Number.parseInt(value, 10);
    else if (type === "second") parts.seconds = Number.parseInt(value, 10);
  }

  return parts;
}

const DAY_MS = 86_400_000;
const MAX_CACHED_ZONE_DAYS = 8192;
/** Offsets by zone and UTC day; null marks a day on which the zone's clock changes. */
const zoneDayOffsets = new Map<string, Map<number, number | null>>();
let cachedZoneDays = 0;

/** Hermes and older browsers know only named zones, and imported files can hold offsets such as +05:45. */
const FIXED_OFFSET = /^([+-])(\d{2}):(\d{2})$/;

function readZoneOffset(time: number, timezone: string): number {
  const [, sign, offsetHours, offsetMinutes] = FIXED_OFFSET.exec(timezone) ?? [];
  if (sign) return Number(`${sign}1`) * (Number(offsetHours) * 60 + Number(offsetMinutes)) * 60_000;
  const { year, month, day, hours, minutes, seconds } = readZonedDateParts(new Date(time), timezone);
  return Date.UTC(year, month - 1, day, hours, minutes, seconds) - Math.floor(time / 1000) * 1000;
}

/** How far the zone's wall clock is ahead of UTC; Intl is slow, so a day that starts and ends on one offset is read once. */
function getZoneOffset(time: number, timezone: string): number {
  const day = Math.floor(time / DAY_MS);
  let offset = zoneDayOffsets.get(timezone)?.get(day);
  if (offset === undefined) {
    const start = readZoneOffset(day * DAY_MS, timezone);
    offset = readZoneOffset((day + 1) * DAY_MS, timezone) === start ? start : null;
    if (cachedZoneDays >= MAX_CACHED_ZONE_DAYS) {
      zoneDayOffsets.clear();
      cachedZoneDays = 0;
    }
    const days = zoneDayOffsets.get(timezone) ?? new Map<number, number | null>();
    zoneDayOffsets.set(timezone, days.set(day, offset));
    cachedZoneDays++;
  }
  return offset ?? readZoneOffset(time, timezone);
}

export function getZonedDateParts(date: Date, timezone: string): ZonedDateParts {
  const time = date.getTime();
  const wall = new Date(time + getZoneOffset(time, timezone));
  return {
    year: wall.getUTCFullYear(),
    month: wall.getUTCMonth() + 1,
    day: wall.getUTCDate(),
    hours: wall.getUTCHours(),
    minutes: wall.getUTCMinutes(),
    seconds: wall.getUTCSeconds(),
  };
}

/** Never builds a device-local date: the hour the device's own clock skips would come out an hour late. */
export function zonedDateTimeToUtc(
  parts: Pick<ZonedDateParts, "year" | "month" | "day" | "hours" | "minutes"> & {
    seconds?: number;
  },
  timezone: string,
): Date {
  const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hours, parts.minutes, parts.seconds ?? 0);
  if (Number.isNaN(wall)) return new Date(Number.NaN);
  const guess = wall - getZoneOffset(wall, timezone);
  return new Date(wall - getZoneOffset(guess, timezone));
}

export function utcToPickerDate(utc: Date, timezone: string): Date {
  const { year, month, day } = getZonedDateParts(utc, timezone);
  return new Date(year, month - 1, day);
}

export function formatWallClockTime(date: Date, timezone: string): string {
  const { hours, minutes } = getZonedDateParts(date, timezone);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function formatInUserTimezone(
  date: Date,
  timezone: string,
  pattern: string,
): string {
  return formatInTimeZone(date, timezone, pattern);
}

export function wallClockToUtc(
  calendarDay: Date,
  hours: number,
  minutes: number,
  timezone: string,
): Date {
  return zonedDateTimeToUtc(
    {
      year: calendarDay.getFullYear(),
      month: calendarDay.getMonth() + 1,
      day: calendarDay.getDate(),
      hours,
      minutes,
    },
    timezone,
  );
}

export function pickerDateAndTimeToUtc(
  pickerDate: Date,
  timeHHMM: string,
  timezone: string,
): Date {
  const [hours = 0, minutes = 0] = timeHHMM.split(":").map(Number);
  return wallClockToUtc(pickerDate, hours, minutes, timezone);
}

export function pickerDateToAllDayUtcRange(
  pickerStart: Date,
  pickerEnd: Date,
  timezone?: string | null,
): { start: Date; end: Date } {
  const resolvedTimezone = resolveTimezone(timezone);
  const start = wallClockToUtc(pickerStart, 0, 0, resolvedTimezone);
  const end = zonedDateTimeToUtc(
    {
      year: pickerEnd.getFullYear(),
      month: pickerEnd.getMonth() + 1,
      day: pickerEnd.getDate(),
      hours: 23,
      minutes: 59,
      seconds: 59,
    },
    resolvedTimezone,
  );

  return { start, end };
}

export function isStartOfZonedDay(instant: Date, timezone: string): boolean {
  const parts = getZonedDateParts(instant, timezone);
  return parts.hours === 0 && parts.minutes === 0 && parts.seconds === 0;
}

export function isSamePickerDay(left: Date, right: Date): boolean {
  return comparePickerDays(left, right) === 0;
}

/** Compare picker calendar days by Y-M-D only (not as UTC instants). */
export function comparePickerDays(left: Date, right: Date): number {
  const yearDelta = left.getFullYear() - right.getFullYear();
  if (yearDelta !== 0) return yearDelta;
  const monthDelta = left.getMonth() - right.getMonth();
  if (monthDelta !== 0) return monthDelta;
  return left.getDate() - right.getDate();
}

function isUtcMidnight(instant: Date): boolean {
  return (
    instant.getUTCHours() === 0 &&
    instant.getUTCMinutes() === 0 &&
    instant.getUTCSeconds() === 0 &&
    instant.getUTCMilliseconds() === 0
  );
}

export type CalendarDayRangeOptions = {
  allDay?: boolean;
  /** Timezone the all-day event was saved in; its dates must not shift with the viewer's timezone. */
  eventTimezone?: string | null;
};

function isUtcEndOfDay(instant: Date): boolean {
  return (
    instant.getUTCHours() === 23 &&
    instant.getUTCMinutes() === 59 &&
    instant.getUTCSeconds() === 59
  );
}

function getAllDayEventTimezone(
  start: Date,
  end: Date,
  viewerTimezone: string,
  eventTimezone?: string | null,
): string {
  // Local midnight is never UTC midnight outside UTC+0, so this range can only be a UTC date encoding.
  if (isUtcMidnight(start) && (isUtcMidnight(end) || isUtcEndOfDay(end))) {
    return "UTC";
  }

  return resolveTimezone(eventTimezone?.trim() || viewerTimezone);
}

/** Inclusive first/last picker days of an event; all-day ends may be exclusive midnight, 23:59:59, or UTC boundaries. */
export function getInclusiveCalendarDayRange(
  start: Date,
  end: Date,
  timezone: string,
  options?: CalendarDayRangeOptions,
): { firstDay: Date; lastDay: Date } {
  const rawStart = new Date(start);
  const rawEnd = new Date(end);

  if (options?.allDay) {
    const allDayTimezone = getAllDayEventTimezone(
      rawStart,
      rawEnd,
      timezone,
      options.eventTimezone,
    );
    const firstDay = utcToPickerDate(rawStart, allDayTimezone);

    if (rawEnd <= rawStart) {
      return { firstDay, lastDay: firstDay };
    }

    const endPickerDay = utcToPickerDate(rawEnd, allDayTimezone);

    if (isSamePickerDay(firstDay, endPickerDay)) {
      return { firstDay, lastDay: firstDay };
    }

    if (isStartOfZonedDay(rawEnd, allDayTimezone) || isUtcMidnight(rawEnd)) {
      return { firstDay, lastDay: addDays(endPickerDay, -1) };
    }

    return { firstDay, lastDay: endPickerDay };
  }

  const resolvedTimezone = resolveTimezone(timezone);
  const firstDay = utcToPickerDate(rawStart, resolvedTimezone);

  let lastInstant = rawEnd;
  if (rawEnd > rawStart && isStartOfZonedDay(rawEnd, resolvedTimezone)) {
    lastInstant = new Date(rawEnd.getTime() - 1);
  }

  const lastDay = utcToPickerDate(lastInstant, resolvedTimezone);
  return { firstDay, lastDay };
}

export function spansMultipleCalendarDays(
  start: Date,
  end: Date,
  timezone: string,
  options?: CalendarDayRangeOptions,
): boolean {
  const { firstDay, lastDay } = getInclusiveCalendarDayRange(
    start,
    end,
    timezone,
    options,
  );

  return !isSamePickerDay(firstDay, lastDay);
}

export function isSameCalendarDayInTimezone(
  instant: Date,
  calendarDay: Date,
  timezone: string,
): boolean {
  const instantParts = getZonedDateParts(instant, timezone);

  return (
    instantParts.year === calendarDay.getFullYear() &&
    instantParts.month === calendarDay.getMonth() + 1 &&
    instantParts.day === calendarDay.getDate()
  );
}

export function isTodayInTimezone(calendarDay: Date, timezone: string): boolean {
  const today = utcToPickerDate(new Date(), timezone);

  return (
    calendarDay.getFullYear() === today.getFullYear() &&
    calendarDay.getMonth() === today.getMonth() &&
    calendarDay.getDate() === today.getDate()
  );
}

export function getWeekCalendarDays(
  currentDate: Date,
  weekStartDay: number,
  timezone: string,
): Date[] {
  const anchor = utcToPickerDate(currentDate, timezone);
  const weekStartsOn = (((weekStartDay % 7) + 7) % 7) as DayOfWeek;
  const weekStart = startOfWeek(anchor, { weekStartsOn });
  const weekEnd = endOfWeek(anchor, { weekStartsOn });

  return eachDayOfInterval({ start: weekStart, end: weekEnd });
}

export function getWeekCalendarRange(
  currentDate: Date,
  weekStartDay: number,
  timezone?: string | null,
): { start: Date; end: Date } {
  const days = getWeekCalendarDays(
    currentDate,
    weekStartDay,
    resolveTimezone(timezone),
  );

  return {
    start: days[0] ?? currentDate,
    end: days[days.length - 1] ?? currentDate,
  };
}

export function getZonedDayUtcBounds(
  calendarDay: Date,
  timezone: string,
): { start: Date; end: Date } {
  const start = wallClockToUtc(calendarDay, 0, 0, timezone);
  const nextCalendarDay = addDays(calendarDay, 1);
  const end = wallClockToUtc(nextCalendarDay, 0, 0, timezone);

  return { start, end };
}

export function eventOverlapsZonedCalendarDay(
  eventStart: Date,
  eventEnd: Date,
  calendarDay: Date,
  timezone: string,
  options?: CalendarDayRangeOptions,
): boolean {
  if (options?.allDay) {
    const { firstDay, lastDay } = getInclusiveCalendarDayRange(
      eventStart,
      eventEnd,
      timezone,
      options,
    );
    const dayTime = startOfDay(calendarDay).getTime();
    const firstTime = startOfDay(firstDay).getTime();
    const lastTime = startOfDay(lastDay).getTime();

    return dayTime >= firstTime && dayTime <= lastTime;
  }

  const { start: dayStart, end: dayEnd } = getZonedDayUtcBounds(
    calendarDay,
    timezone,
  );

  return eventStart < dayEnd && eventEnd > dayStart;
}

export function formatCalendarDayKey(calendarDay: Date): string {
  const year = calendarDay.getFullYear();
  const month = String(calendarDay.getMonth() + 1).padStart(2, "0");
  const day = String(calendarDay.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

export function formatCalendarMonthKey(calendarDay: Date): string {
  const year = calendarDay.getFullYear();
  const month = String(calendarDay.getMonth() + 1).padStart(2, "0");

  return `${year}-${month}`;
}

export function formatCalendarWeekKey(
  instant: Date,
  weekStartDay = 1,
  timezone?: string | null,
): string {
  const days = getWeekCalendarDays(
    instant,
    weekStartDay,
    resolveTimezone(timezone),
  );
  return `${formatCalendarDayKey(days[0] ?? instant)}:${formatCalendarDayKey(
    days[6] ?? instant,
  )}`;
}

export function formatInstantCalendarDayKey(
  instant: Date,
  timezone?: string | null,
): string {
  return formatCalendarDayKey(utcToPickerDate(instant, resolveTimezone(timezone)));
}

export function formatInstantCalendarMonthKey(
  instant: Date,
  timezone?: string | null,
): string {
  return formatCalendarMonthKey(utcToPickerDate(instant, resolveTimezone(timezone)));
}

export function parseCalendarDayKey(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    return null;
  }

  const year = Number.parseInt(match[1] ?? "0", 10);
  const month = Number.parseInt(match[2] ?? "0", 10);
  const day = Number.parseInt(match[3] ?? "0", 10);

  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day)
  ) {
    return null;
  }

  return new Date(year, month - 1, day);
}

export function wallClockFromCalendarDayKey(
  dayKey: string,
  hours: number,
  minutes: number,
  timezone: string,
): Date | null {
  const calendarDay = parseCalendarDayKey(dayKey);
  if (!calendarDay) {
    return null;
  }

  return wallClockToUtc(calendarDay, hours, minutes, timezone);
}
