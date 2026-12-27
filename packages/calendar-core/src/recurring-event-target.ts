import { RecurrenceEngine, type RecurrenceRule } from "@workspace/calendar-ics/recurrence";
import type {
  CalendarEvent,
  RecurringEventUpdates,
  UpdateEventRequest,
} from "./types";
import {
  getZonedDateParts,
  resolveTimezone,
} from "./timezone";

type RecurringEventLike = Pick<
  CalendarEvent,
  "id" | "start" | "recurrence" | "parentEventId" | "isRecurringInstance"
>;

type TimedRange = { start: Date | string; end: Date | string };

export interface RecurringEventTarget {
  parentEventId: string;
  occurrenceDate: string;
  /** Set when the occurrence was already edited once and lives as its own row. */
  detachedEventId: string | null;
}

const OCCURRENCE_ID_SUFFIX =
  /_(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)$/;

/** The stored row behind an event id: a generated occurrence's series row, otherwise the id itself. */
export function storedEventId(id: string): string {
  const occurrenceMatch = id.match(OCCURRENCE_ID_SUFFIX);
  return occurrenceMatch ? id.slice(0, -occurrenceMatch[0].length) : id;
}

/** The occurrence an id names, read from its series row, whose own dates belong to the first occurrence. */
export function occurrenceOfSeries(
  series: CalendarEvent,
  occurrenceId: string,
): CalendarEvent {
  const date = occurrenceId.match(OCCURRENCE_ID_SUFFIX)?.[1];
  const start = date ? new Date(date) : new Date(series.start);
  const duration =
    new Date(series.end).getTime() - new Date(series.start).getTime();
  return {
    ...series,
    id: occurrenceId,
    parentEventId: series.id,
    isRecurringInstance: true,
    start,
    end: new Date(start.getTime() + duration),
  };
}

function toIsoInstant(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

/** Generated occurrences use `parentId_ISODate` ids; pass the pre-edit event so the occurrence date is the original one. */
export function resolveRecurringEventTarget(
  event: RecurringEventLike | null | undefined,
): RecurringEventTarget | null {
  if (!event?.id) return null;

  const occurrenceMatch = event.id.match(OCCURRENCE_ID_SUFFIX);
  if (occurrenceMatch?.[1]) {
    return {
      parentEventId:
        event.parentEventId || event.id.slice(0, -occurrenceMatch[0].length),
      occurrenceDate: occurrenceMatch[1],
      detachedEventId: null,
    };
  }

  if (event.recurrence || event.isRecurringInstance) {
    return {
      parentEventId: event.id,
      occurrenceDate: toIsoInstant(event.start),
      detachedEventId: null,
    };
  }

  if (event.parentEventId) {
    return {
      parentEventId: event.parentEventId,
      occurrenceDate: toIsoInstant(event.start),
      detachedEventId: event.id,
    };
  }

  return null;
}

/** Whether "this and following" from this occurrence is the whole series: its first one is listed under the id of the series itself. */
export function isFirstOccurrence(event: RecurringEventLike): boolean {
  const target = resolveRecurringEventTarget(event);
  return !!target && !target.detachedEventId && target.parentEventId === event.id;
}

/** The half a split made names the series it came from, but is one of its own. */
export function isRecurringSeriesMember(
  event: Pick<CalendarEvent, "id" | "parentEventId" | "recurrence">,
  parentEventId: string,
): boolean {
  return (
    event.id === parentEventId ||
    (event.parentEventId === parentEventId && !event.recurrence) ||
    event.id.startsWith(`${parentEventId}_`)
  );
}

/** Drops what the recurring edit endpoint rejects: null reminder/recurrence and unknown fields. */
export function toRecurringEventUpdates(
  updates: UpdateEventRequest | Record<string, unknown>,
): RecurringEventUpdates {
  const source = updates as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of [
    "title",
    "description",
    "start",
    "end",
    "location",
    "calendarId",
    "categoryId",
    "color",
    "timezone",
  ] as const) {
    if (typeof source[key] === "string") result[key] = source[key];
  }
  if (typeof source.allDay === "boolean") result.allDay = source.allDay;
  if (Array.isArray(source.participants))
    result.participants = source.participants;
  if (typeof source.reminder === "number") result.reminder = source.reminder;
  if (typeof source.recurrence === "string") {
    result.recurrence = source.recurrence;
  }
  return result as RecurringEventUpdates;
}

/** Whether changing the occurrence back also puts the others back: one changed on its own can pass on a length or time of day they did not have. */
export function isSeriesEditReversible(
  event: RecurringEventLike & TimedRange & { allDay?: boolean },
  next: { start?: string; end?: string; allDay?: boolean },
): boolean {
  if (!resolveRecurringEventTarget(event)?.detachedEventId) return true;
  const elapsed = ({ start, end }: TimedRange) => new Date(end).getTime() - new Date(start).getTime();
  const isShorter = elapsed({ start: next.start ?? event.start, end: next.end ?? event.end }) < elapsed(event);
  return !isShorter && (next.allDay ?? event.allDay) === event.allDay;
}

const DAY_MS = 86_400_000;
const dayOf = (stamp: number) => Math.floor(stamp / DAY_MS);
const timeOfDay = (stamp: number) => stamp - dayOf(stamp) * DAY_MS;

/** Whether a series that now starts at `series` has the occurrence moved between these days where it was dropped: months differ in length, so moving both as many days can end on two dates. */
export function landsWithSeries(
  recurrence: string,
  series: Date | string,
  from: Date | string,
  to: Date | string,
): boolean {
  const rule = RecurrenceEngine.parseRecurrenceRule(recurrence);
  if (rule?.frequency !== "monthly" && rule?.frequency !== "yearly") return true;
  const wallClock = (value: Date | string) => wallClockStamp(value, rule.timezone ?? "UTC");
  if (dayOf(wallClock(from)) === dayOf(wallClock(to))) return true;
  const [first, dropped] = [new Date(wallClock(series)), new Date(wallClock(to))];
  return (
    first.getUTCDate() === dropped.getUTCDate() &&
    (rule.frequency === "monthly" || first.getUTCMonth() === dropped.getUTCMonth())
  );
}

/** Moves the series as far as one of its occurrences moved, so "all events" keeps it anchored instead of jumping there; `retimed` sets a new time of day, as All day does. */
export function shiftRecurringSeriesTimes(input: {
  series: TimedRange;
  occurrence: TimedRange;
  next: { start?: string; end?: string };
  timezone?: string | null;
  retimed?: boolean;
}): { start?: string; end?: string } {
  const { series, occurrence } = input;
  const timezone = resolveTimezone(input.timezone);
  const stamps = ({ start, end }: TimedRange) => {
    const [from, to] = [wallClockStamp(start, timezone), wallClockStamp(end, timezone)];
    return { start: from, length: to - from };
  };
  const elapsed = ({ start, end }: TimedRange) => new Date(end).getTime() - new Date(start).getTime();
  const next = { start: input.next.start || occurrence.start, end: input.next.end || occurrence.end };
  const [own, before, after] = [stamps(series), stamps(occurrence), stamps(next)];
  const start = input.retimed
    ? (dayOf(own.start) + dayOf(after.start) - dayOf(before.start)) * DAY_MS + timeOfDay(after.start)
    : own.start + after.start - before.start;
  const grown = elapsed(next) === elapsed(occurrence) ? 0 : after.length - before.length;
  // An occurrence longer than the others can shrink by more than they last; then they take its new length.
  const end = start + (input.retimed || own.length + grown <= 0 ? after.length : own.length + grown);
  const moved = { start: fromWallClock(start, timezone), end: fromWallClock(end, timezone) };
  const isNew = (key: "start" | "end") => moved[key].getTime() !== new Date(series[key]).getTime();
  return {
    ...(isNew("start") ? { start: moved.start.toISOString() } : {}),
    ...(isNew("end") ? { end: moved.end.toISOString() } : {}),
  };
}

/** The rule for a series whose start moved, or for the half that begins at its occurrence `from`: the days it names and its end move as far and a count leaves out what came before, read in the rule's own zone like the server does, or in `timezone` once moved there; null when those days cannot all move that way. */
export function shiftRecurrenceRule(
  recurrence: string,
  from: Date | string,
  to: Date | string,
  seriesStart: Date | string = from,
  timezone?: string,
): string | null {
  const stored = RecurrenceEngine.parseRecurrenceRule(recurrence);
  if (!stored) return recurrence;
  const zone = stored.timezone ?? "UTC";
  const nextZone = timezone ?? zone;
  const [before, after] = [wallClockStamp(from, zone), wallClockStamp(to, nextZone)];
  const rule = nameClampedDay(stored, wallClockStamp(seriesStart, zone), before);
  const named = shiftNamedDays(rule, before, after);
  if (!named) return null;
  const until = rule.until && shiftRuleEnd(rule.until, [rule, before], [{ ...rule, ...named }, after], [zone, nextZone]);
  const sameEnd = until?.getTime() === rule.until?.getTime();
  if (sameEnd && nextZone === zone && rule === stored && Object.keys(named).length === 0) return recurrence;
  const count = rule.count && countFrom(stored, wallClockStamp(seriesStart, zone), before);
  return JSON.stringify({
    ...rule,
    ...named,
    ...(count ? { count } : {}),
    ...(sameEnd ? {} : { until }),
    ...(nextZone === zone ? {} : { timezone: nextZone }),
  });
}

/** What a rule's COUNT leaves for the half that begins at one of its occurrences, as the API counts it. */
function countFrom(rule: RecurrenceRule, seriesStart: number, occurrence: number): number {
  let left = rule.count ?? 1;
  for (const day of RecurrenceEngine.occurrenceDays(rule, seriesStart)) {
    if (day >= dayOf(occurrence) || left <= 1) break;
    left--;
  }
  return left;
}

/** A series that starts on the 31st has its February occurrence on the 28th; a half that begins there has to name the 31st to keep it. */
function nameClampedDay(rule: RecurrenceRule, seriesStart: number, occurrence: number): RecurrenceRule {
  const day = new Date(seriesStart).getUTCDate();
  const isMonthBased = rule.frequency === "monthly" || rule.frequency === "yearly";
  const isClamped = isMonthBased && !rule.byMonthDay?.length && day !== new Date(occurrence).getUTCDate();
  return isClamped ? { ...rule, byMonthDay: [day] } : rule;
}

/** The weekdays or dates a rule names after its first day moved; null when they would no longer be the days that far from the old ones. */
function shiftNamedDays(
  rule: RecurrenceRule,
  before: number,
  after: number,
): Pick<RecurrenceRule, "byWeekDay" | "byMonthDay" | "byMonth"> | null {
  const days = dayOf(after) - dayOf(before);
  if (days === 0) return {};
  const [first, next] = [new Date(before), new Date(after)];
  if (rule.frequency === "daily" || rule.frequency === "weekly") {
    const byWeekDay = rule.byWeekDay ?? [];
    if (byWeekDay.length === 0) return {};
    // A rule for every second week needs all its days to stay within the same weeks.
    const weekStart = rule.weekStart ?? 1;
    const weeks = [first.getUTCDay(), ...byWeekDay].map((day) => Math.floor((((day - weekStart + 7) % 7) + days) / 7));
    if (rule.frequency === "weekly" && rule.interval > 1 && new Set(weeks).size > 1) return null;
    return { byWeekDay: byWeekDay.map((day) => (((day + days) % 7) + 7) % 7) };
  }
  const [byMonthDay, byMonth] = [rule.byMonthDay ?? [], rule.byMonth ?? []];
  const monthEnd = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const namesOnlyFirst =
    byMonthDay.length <= 1 &&
    byMonth.length <= 1 &&
    // A date past the end of a month falls on its last day.
    byMonthDay.every((day) => Math.min(day, monthEnd) === first.getUTCDate()) &&
    byMonth.every((month) => month === first.getUTCMonth() + 1);
  if (namesOnlyFirst) {
    return {
      ...(byMonthDay.length > 0 ? { byMonthDay: [next.getUTCDate()] } : {}),
      ...(byMonth.length > 0 ? { byMonth: [next.getUTCMonth() + 1] } : {}),
    };
  }
  const inEveryMonth = (day: number) => day >= 1 && day <= 28;
  const moved = byMonthDay.map((day) => day + days);
  const sameMonth = first.getUTCMonth() === next.getUTCMonth() && first.getUTCFullYear() === next.getUTCFullYear();
  if (!sameMonth || ![...byMonthDay, ...moved].every(inEveryMonth)) return null;
  return byMonthDay.length > 0 ? { byMonthDay: moved } : {};
}

/** A rule and the first occurrence it counts from, in its own wall clock. */
type AnchoredRule = readonly [rule: RecurrenceRule, start: number];

/** Whole days keep the end on the day people picked; the exact distance is taken only when the last occurrence would else fall outside it, or one more inside. */
function shiftRuleEnd(until: Date, before: AnchoredRule, after: AnchoredRule, [zone, nextZone]: [string, string]): Date {
  const [[rule, from], [, to]] = [before, after];
  if (Number.isNaN(until.getTime()) || (from === to && zone === nextZone)) return until;
  const end = wallClockStamp(until, zone);
  const countsLastDay = (start: number, stamp = end) => timeOfDay(start) <= timeOfDay(stamp);
  const days = dayOf(to) - dayOf(from);
  let distance = countsLastDay(from) === countsLastDay(to) ? days * DAY_MS : to - from;
  if (days !== 0 && (rule.frequency === "monthly" || rule.frequency === "yearly")) {
    const lastDay = (start: number, stamp: number) => dayOf(stamp) - (countsLastDay(start, stamp) ? 0 : 1);
    const lastMovedDay = lastDay(to, end + distance);
    distance += (sameLastOccurrence(before, after, lastDay(from, end), lastMovedDay) - lastMovedDay) * DAY_MS;
  }
  const moved = distance === 0 && zone === nextZone ? until : fromWallClock(end + distance, nextZone);
  if (!countsLastDay(to, end + distance)) return moved;
  // A time the clocks skip on the last day comes an hour later than it says.
  const lastStart = fromWallClock(dayOf(end + distance) * DAY_MS + timeOfDay(to), nextZone);
  return lastStart > moved ? lastStart : moved;
}

/** The day nearest to `lastMovedDay` that ends the moved rule on the same occurrence: a date past the end of a month falls on its last day, so the last one can move less far than the first. */
function sameLastOccurrence(
  before: AnchoredRule,
  after: AnchoredRule,
  lastDay: number,
  lastMovedDay: number,
): number {
  const movedDays = RecurrenceEngine.occurrenceDays(...after);
  let [last, next] = [-Infinity, movedDays.next().value];
  for (const day of RecurrenceEngine.occurrenceDays(...before)) {
    if (day > lastDay) break;
    [last, next] = [next, movedDays.next().value];
  }
  return Math.max(last, Math.min(lastMovedDay, next - 1));
}

/** As the recurrence engine reads it, which also settles a time the clocks skip, whatever zone the device is in. */
function fromWallClock(stamp: number, timezone: string): Date {
  return RecurrenceEngine.fromRuleContextDate(new Date(stamp), timezone);
}

function wallClockStamp(value: Date | string, timezone: string): number {
  const instant = new Date(value);
  const parts = getZonedDateParts(instant, timezone);
  return Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hours,
    parts.minutes,
    parts.seconds,
    instant.getUTCMilliseconds(),
  );
}
