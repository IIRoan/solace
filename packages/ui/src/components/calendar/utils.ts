import {
  addDays,
  isSameDay,
  startOfDay,
  endOfDay,
  isWithinInterval,
  isBefore,
  isAfter,
} from "date-fns";
import {
  eventOverlapsCalendarDay,
  eventSpansMultipleCalendarDays,
  formatCalendarDayKey,
  getEventCalendarDayRange,
  getTimedTimelineEventsForDay,
  getZonedDateParts,
  getZonedDayUtcBounds,
  isSameCalendarDayInTimezone,
  isSamePickerDay,
  resolveTimezone,
  timedEventOverlapsBounds,
} from "@workspace/calendar-core";

import type { CalendarEvent } from "./types";
export {
  getColorSwatchBorderValue,
  getColorSwatchValue,
  getEventColorStyles,
  isHexColor,
  resolveEventColorValue,
  resolveInlineColorValue,
} from "./color-utils";

/** True for ghost previews that mergePreviewCalendarEvents injected with an isPreview flag. */
export function isPreviewEvent(event: CalendarEvent): boolean {
  return (event as CalendarEvent & { isPreview?: boolean }).isPreview === true;
}

/** Border-radius classes for an event's position in a multi-day span. */
export function getBorderRadiusClasses(
  isFirstDay: boolean,
  isLastDay: boolean,
  options?: { connectAcrossCells?: boolean },
): string {
  const connectAcrossCells = options?.connectAcrossCells !== false;

  if (isFirstDay && isLastDay) {
    return "rounded-[min(9px,20cqw)]";
  }

  if (isFirstDay) {
    return connectAcrossCells
      ? "rounded-l-[9px] rounded-r-none not-in-data-[slot=popover-content]:w-[calc(100%+5px)]"
      : "rounded-l-[9px] rounded-r-none";
  }

  if (isLastDay) {
    return connectAcrossCells
      ? "rounded-r-[9px] rounded-l-none not-in-data-[slot=popover-content]:w-[calc(100%+4px)] not-in-data-[slot=popover-content]:-translate-x-[4px]"
      : "rounded-r-[9px] rounded-l-none";
  }

  return connectAcrossCells
    ? "rounded-none not-in-data-[slot=popover-content]:w-[calc(100%+9px)] not-in-data-[slot=popover-content]:-translate-x-[4px]"
    : "rounded-none";
}

/** All-day header row: true all-day events plus timed events spanning multiple days. */
export function isAllDayRowEvent(
  event: CalendarEvent,
  timezone?: string,
): boolean {
  return event.allDay === true || isMultiDayEvent(event, timezone);
}

/** Border segment flags for an event on a specific calendar day. */
export function getEventSegmentForCalendarDay(
  event: CalendarEvent,
  calendarDay: Date,
  timezone: string,
): { isFirstDay: boolean; isLastDay: boolean } {
  const { firstDay, lastDay } = getEventCalendarDayRange(event, timezone);

  return {
    isFirstDay: isSamePickerDay(calendarDay, firstDay),
    isLastDay: isSamePickerDay(calendarDay, lastDay),
  };
}

export function isMultiDayEvent(
  event: CalendarEvent,
  timezone?: string,
): boolean {
  if (timezone) {
    return eventSpansMultipleCalendarDays(event, timezone);
  }

  const rawStart = new Date(event.start);
  const rawEnd = new Date(event.end);
  const eventStart = startOfDay(rawStart);
  let eventEnd = startOfDay(rawEnd);

  if (event.allDay && eventEnd > eventStart) {
    eventEnd = addDays(eventEnd, -1);
  }

  return !isSameDay(eventStart, eventEnd);
}

/** Interval for overlap checks: day granularity compares day boundaries; time granularity uses the actual instants. */
export function getEventInterval(
  event: CalendarEvent,
  granularity: "day" | "time" = "day",
  timezone?: string,
): { start: Date; end: Date } {
  const rawStart = new Date(event.start);
  const rawEnd = new Date(event.end);

  if (granularity === "time") {
    // Use precise times; guard against inverted ranges
    const start = rawStart <= rawEnd ? rawStart : rawEnd;
    const end = rawEnd >= rawStart ? rawEnd : rawStart;
    return { start, end };
  }

  if (timezone) {
    const { firstDay, lastDay } = getEventCalendarDayRange(event, timezone);

    if (!event.allDay && isSamePickerDay(firstDay, lastDay)) {
      return { start: rawStart, end: rawEnd };
    }

    return {
      start: getZonedDayUtcBounds(firstDay, timezone).start,
      end: getZonedDayUtcBounds(lastDay, timezone).end,
    };
  }

  // Day-level comparisons: inclusive of the final day
  const start = startOfDay(rawStart);
  const end = endOfDay(rawEnd);
  return { start, end };
}

export function eventOverlapsRange(
  event: CalendarEvent,
  rangeStart: Date,
  rangeEnd: Date,
  granularity: "day" | "time" = "day",
  timezone?: string,
): boolean {
  const { start, end } = getEventInterval(event, granularity, timezone);
  const bounds =
    granularity === "day" && timezone
      ? {
        start: getZonedDayUtcBounds(rangeStart, timezone).start,
        end: getZonedDayUtcBounds(rangeEnd, timezone).end,
      }
      : null;
  const rStart = bounds
    ? bounds.start
    : granularity === "day"
      ? startOfDay(rangeStart)
      : rangeStart;
  const rEnd = bounds
    ? bounds.end
    : granularity === "day"
      ? endOfDay(rangeEnd)
      : rangeEnd;

  return start < rEnd && end > rStart;
}

export function calendarDayOverlapsEvent(
  event: CalendarEvent,
  calendarDay: Date,
  timezone: string,
): boolean {
  return eventOverlapsCalendarDay(event, calendarDay, timezone);
}

export { getTimedTimelineEventsForDay };

export function getEventsForDay(
  events: CalendarEvent[],
  day: Date,
  timezone?: string,
): CalendarEvent[] {
  return events
    .filter((event) => {
      const eventStart = new Date(event.start);
      if (timezone && event.allDay) {
        return isSamePickerDay(
          getEventCalendarDayRange(event, timezone).firstDay,
          day,
        );
      }
      if (timezone) {
        return isSameCalendarDayInTimezone(eventStart, day, timezone);
      }
      return isSameDay(day, eventStart);
    })
    .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
}

/** Multi-day events first, then by start time. */
export function sortEvents(
  events: CalendarEvent[],
  timezone?: string,
): CalendarEvent[] {
  const multiDay = new Map(
    events.map((event) => [event, isMultiDayEvent(event, timezone)]),
  );

  return [...events].sort((a, b) => {
    const aIsMultiDay = multiDay.get(a);
    const bIsMultiDay = multiDay.get(b);

    if (aIsMultiDay && !bIsMultiDay) return -1;
    if (!aIsMultiDay && bIsMultiDay) return 1;

    return new Date(a.start).getTime() - new Date(b.start).getTime();
  });
}

/** Multi-day events spanning a day without starting on it. */
export function getSpanningEventsForDay(
  events: CalendarEvent[],
  day: Date,
  timezone?: string,
): CalendarEvent[] {
  const { start: dayStart, end: dayEnd } = timezone
    ? getZonedDayUtcBounds(day, timezone)
    : { start: startOfDay(day), end: endOfDay(day) };

  return events.filter((event) => {
    if (!timezone && !isMultiDayEvent(event)) return false;
    const { firstDay, lastDay } = getEventCalendarDayRange(
      event,
      timezone ?? resolveTimezone(),
    );
    if (timezone && isSamePickerDay(firstDay, lastDay)) return false;
    const intervalStart = timezone
      ? getZonedDayUtcBounds(firstDay, timezone).start
      : startOfDay(firstDay);
    const intervalEnd = timezone
      ? getZonedDayUtcBounds(lastDay, timezone).end
      : endOfDay(lastDay);

    return (
      !(timezone
        ? isSamePickerDay(day, firstDay)
        : isSameDay(day, firstDay)) &&
      intervalStart < dayEnd &&
      intervalEnd > dayStart
    );
  });
}

/** Events starting, ending, or spanning the day. */
export function getAllEventsForDay(
  events: CalendarEvent[],
  day: Date,
  timezone?: string,
): CalendarEvent[] {
  if (timezone) {
    return events.filter((event) =>
      calendarDayOverlapsEvent(event, day, timezone),
    );
  }

  const dayStart = startOfDay(day);
  const dayEnd = endOfDay(day);

  return events.filter((event) =>
    eventOverlapsRange(event, dayStart, dayEnd, "day"),
  );
}

export type MonthDayBuckets = {
  /** What each line of the cell holds; an event keeps its line all week and null keeps a line free for one. */
  lanes: Array<CalendarEvent | null>;
  allEvents: CalendarEvent[];
};

/** The events of every grid day (keyed by `day.toISOString()`), with each event's day range derived once. */
export function getMonthDayBuckets(
  events: CalendarEvent[],
  weeks: Date[][],
  timezone: string,
): Map<string, MonthDayBuckets> {
  const spans = events
    .map((event) => {
      const { firstDay, lastDay } = getEventCalendarDayRange(event, timezone);
      return {
        event,
        start: new Date(event.start),
        end: new Date(event.end),
        firstDayTime: startOfDay(firstDay).getTime(),
        lastDayTime: startOfDay(lastDay).getTime(),
        multiDay: !isSamePickerDay(firstDay, lastDay),
      };
    })
    .sort((a, b) =>
      a.multiDay === b.multiDay ? a.start.getTime() - b.start.getTime() : a.multiDay ? -1 : 1,
    );

  const buckets = new Map<string, MonthDayBuckets>();
  for (const week of weeks) {
    const laneOf = new Map<CalendarEvent, number>();
    for (const day of week) {
      const bounds = getZonedDayUtcBounds(day, timezone);
      const dayTime = startOfDay(day).getTime();
      const lanes: Array<CalendarEvent | null> = [];
      const joining: CalendarEvent[] = [];
      const allEvents: CalendarEvent[] = [];

      for (const { event, start, end, firstDayTime, lastDayTime } of spans) {
        const onDay = dayTime >= firstDayTime && dayTime <= lastDayTime;
        if (onDay) {
          const lane = laneOf.get(event);
          if (lane === undefined) joining.push(event);
          else lanes[lane] = event;
        }
        if (event.allDay ? onDay : timedEventOverlapsBounds(start, end, bounds)) {
          allEvents.push(event);
        }
      }
      for (const event of joining) {
        let lane = 0;
        while (lanes[lane]) lane += 1;
        lanes[lane] = event;
        laneOf.set(event, lane);
      }
      buckets.set(day.toISOString(), {
        lanes: Array.from(lanes, (event) => event ?? null),
        allEvents,
      });
    }
  }

  return buckets;
}

export function addMinutesToDate(date: Date, minutes: number): Date {
  const result = new Date(date);
  result.setMinutes(result.getMinutes() + minutes);
  return result;
}
