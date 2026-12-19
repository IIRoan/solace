"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { addDays, eachDayOfInterval, startOfMonth, startOfWeek } from "date-fns";
import {
  buildPaddedCalendarMonthRanges,
  getCalendarMonthKey,
  getZonedDayUtcBounds,
} from "@workspace/calendar-core";
import type { CalendarEvent } from "@workspace/ui/components/calendar/types";
import {
  buildMiniCalendarDayEventsMap,
  toMiniCalendarDayKey,
} from "./mini-calendar-day-events";

interface DateRange {
  start: Date;
  end: Date;
}

interface CalendarEntry {
  id: string;
  color?: string;
}

interface UseMiniCalendarMonthDataOptions {
  calendarMonth: Date;
  calendars?: CalendarEntry[];
  visibleCalendarIds?: ReadonlySet<string>;
  getCachedEventsForRange?: (range: DateRange) => CalendarEvent[] | undefined;
  /** Calls back when cached events may have changed; returns the unsubscribe. */
  subscribeToCachedEvents?: (onChange: () => void) => () => void;
  prefetchRange?: (range: DateRange) => void;
  rangeChangeDebounceMs?: number;
  weekStartDay?: number;
  timezone: string;
}

const subscribeToNothing = () => () => {};

export function useMiniCalendarMonthData({
  calendarMonth,
  calendars,
  visibleCalendarIds,
  getCachedEventsForRange,
  subscribeToCachedEvents,
  prefetchRange,
  rangeChangeDebounceMs = 120,
  weekStartDay = 1,
  timezone,
}: UseMiniCalendarMonthDataOptions) {
  const grid = useMemo(() => {
    const monthStart = startOfMonth(calendarMonth);
    const start = startOfWeek(monthStart, {
      weekStartsOn: (weekStartDay % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6,
    });
    const end = addDays(start, 41); // Always render 6 rows (42 days)
    const days = eachDayOfInterval({ start, end });
    return { start, end, days };
  }, [calendarMonth, weekStartDay]);

  const gridRange = useMemo(
    () => ({
      start: getZonedDayUtcBounds(grid.start, timezone).start,
      end: getZonedDayUtcBounds(grid.end, timezone).end,
    }),
    [grid, timezone],
  );

  const monthKey = getCalendarMonthKey(calendarMonth);

  useEffect(() => {
    if (!prefetchRange) return;
    let cancelled = false;
    const run = () => {
      if (cancelled) return;
      for (const range of buildPaddedCalendarMonthRanges(calendarMonth, {
        adjacentMonthDepth: 2,
        timezone,
      })) {
        prefetchRange(range);
      }
    };

    const timeoutId = window.setTimeout(() => {
      if ("requestIdleCallback" in window) {
        window.requestIdleCallback(run, { timeout: 300 });
      } else {
        run();
      }
    }, rangeChangeDebounceMs);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [calendarMonth, prefetchRange, rangeChangeDebounceMs, timezone]);

  const readSnapshot = useMemo(() => {
    let previous: CalendarEvent[] | undefined;
    return () => {
      const next = getCachedEventsForRange?.(gridRange);
      // Merging padded months creates a fresh array even for unrelated cache writes.
      if (
        previous &&
        next &&
        previous.length === next.length &&
        previous.every((event, index) => event === next[index])
      ) return previous;
      previous = next;
      return next;
    };
  }, [getCachedEventsForRange, gridRange]);
  const cachedEvents = useSyncExternalStore(
    subscribeToCachedEvents ?? subscribeToNothing,
    readSnapshot,
    () => undefined,
  );

  const calendarColorMap = useMemo(() => {
    if (!calendars) return new Map<string, string>();
    return new Map(calendars.map((cal) => [cal.id, cal.color || ""]));
  }, [calendars]);

  const dayEventsMap = useMemo(
    () =>
      buildMiniCalendarDayEventsMap({
        days: grid.days,
        gridStart: grid.start,
        gridEnd: grid.end,
        cachedEvents,
        calendarColorMap,
        visibleCalendarIds,
        timezone,
      }),
    [grid, cachedEvents, calendarColorMap, visibleCalendarIds, timezone],
  );

  return { grid, dayEventsMap, monthKey, toDayKey: toMiniCalendarDayKey };
}
