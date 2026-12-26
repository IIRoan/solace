"use client";

import { useEffect, useRef, useState } from "react";
import { webQueryKeys } from "@/lib/query-keys";
import { queryOptions, useQueries, useQueryClient, type QueryClient, type QueryKey, type UseQueryResult } from "@tanstack/react-query";
import {
  EVENTS_QUERY_KEY,
  type CalendarEvent,
  type CalendarView,
  type ApiError,
  buildPaddedCalendarMonthRanges,
  formatInstantCalendarMonthKey,
  getCalendarMonthKey,
  getPaddedCalendarMonthRange,
  getTimezoneAwareCalendarDateRange,
  resolveTimezone,
  utcToPickerDate,
  wallClockToUtc,
} from "@workspace/calendar-core";
import { calendarApiService } from "@/lib/calendar-api-service";

export interface DateRange {
  start: Date;
  end: Date;
}

interface UseCalendarEventsLoaderOptions {
  cacheTimeout?: number;
  autoRefetch?: boolean;
  preloadMonthsAhead?: number;
  timezone?: string | null;
  /** Date shown before the calendar first moves, so its month loads at once. */
  initialDate?: Date;
  view?: CalendarView;
}

// One padded month range per query key; view switches within the month don't refetch.

/** Days of padding before the 1st and after the last day of the month. */
const MONTH_PADDING_DAYS = 7;

/** Default stale time for event queries (15 minutes). */
const DEFAULT_STALE_TIME = 15 * 60 * 1000;

/** Garbage-collection time for event queries (30 minutes). */
const GC_TIME = 30 * 60 * 1000;

/** Padded fetch range for an account-zone month key (`"YYYY-MM"`). */
export function monthFetchRange(month: string, timezone: string): DateRange {
  const [year = NaN, monthNumber = NaN] = month.split("-").map(Number);
  return getPaddedCalendarMonthRange(
    new Date(year, monthNumber - 1, 1),
    MONTH_PADDING_DAYS,
    timezone,
  );
}

const MONTH_KEY = /^\d{4}-\d{2}$/;

/** What a cached event list covers, or null for the lists under "events" that are not one month. */
export function eventsQueryRange([, month, zone]: QueryKey, timezone: string): DateRange | null {
  return typeof month === "string" && MONTH_KEY.test(month)
    ? monthFetchRange(month, typeof zone === "string" ? zone : timezone)
    : null;
}

/** Stable string key for a calendar month: `"YYYY-MM"`. */
export function monthKey(date: Date): string {
  return getCalendarMonthKey(date);
}

/** Prefetch ranges for the account-zone months adjacent to the instant `center`. */
export function buildViewPrefetchRanges(
  center: Date,
  timezone?: string | null,
): DateRange[] {
  const resolvedTimezone = resolveTimezone(timezone);
  return buildPaddedCalendarMonthRanges(
    utcToPickerDate(center, resolvedTimezone),
    {
      includeCurrent: false,
      adjacentMonthDepth: 2,
      paddingDays: MONTH_PADDING_DAYS,
      timezone: resolvedTimezone,
    },
  );
}

/** Validate, deduplicate, and keep events intersecting `range`, dropping entries without proper Date objects. */
function validateAndCleanEvents(
  items: CalendarEvent[],
  range: DateRange,
): CalendarEvent[] {
  const seen = new Set<string>();
  const cleaned: CalendarEvent[] = [];

  for (const event of items) {
    const start =
      event.start instanceof Date ? event.start : new Date(event.start);
    const end = event.end instanceof Date ? event.end : new Date(event.end);

    // Skip events with invalid or inverted dates
    if (isNaN(start.getTime()) || isNaN(end.getTime()) || start > end) continue;

    // Skip events that don't overlap the fetch range
    if (start > range.end || end < range.start) continue;

    // Deduplicate by id
    if (seen.has(event.id)) continue;
    seen.add(event.id);

    cleaned.push({ ...event, start, end });
  }

  return cleaned;
}

function monthEventsQueryOptions(month: string, timezone: string, staleTime: number) {
  return queryOptions<CalendarEvent[], ApiError>({
    queryKey: webQueryKeys.monthEvents(month, timezone),
    queryFn: async () => {
      const range = monthFetchRange(month, timezone);
      const res = await calendarApiService.getEvents(range.start, range.end);
      return validateAndCleanEvents(res.events, range);
    },
    staleTime,
    gcTime: GC_TIME,
  });
}

/** The month on screen loads itself; asking for it here as well would take its error away and start over. */
function prefetchMonth(queryClient: QueryClient, month: string, timezone: string, staleTime: number) {
  const options = monthEventsQueryOptions(month, timezone, staleTime);
  if (queryClient.getQueryCache().find({ queryKey: options.queryKey, exact: true })?.isActive()) return;
  void queryClient.prefetchQuery(options);
}

const watchCachedEvents = (queryClient: QueryClient, timezone: string, onChange: () => void) =>
  queryClient.getQueryCache().subscribe(({ type, query }) => {
    if (type !== "updated" && type !== "removed" && type !== "added") return;
    const [root, , zone] = query.queryKey;
    if (root === EVENTS_QUERY_KEY[0] && zone === timezone) onChange();
  });

/** The shown months as one list; an event near a month's edge is in both. */
function combineMonths(months: UseQueryResult<CalendarEvent[], ApiError>[]) {
  return {
    events: [...new Map(months.flatMap(({ data = [] }) => data.map((event) => [event.id, event] as const))).values()],
    isPending: months.some((month) => month.isPending),
    isLoadingError: months.some((month) => month.isLoadingError),
    refetch: () => Promise.all(months.map((month) => month.refetch())),
  };
}

export function useCalendarEventsLoader(
  options: UseCalendarEventsLoaderOptions = {},
) {
  const {
    cacheTimeout = DEFAULT_STALE_TIME,
    autoRefetch = true,
    preloadMonthsAhead = 2,
    timezone,
    initialDate,
    view = "month",
  } = options;
  const resolvedTimezone = resolveTimezone(timezone);
  const instantMonthKey = (date: Date) =>
    formatInstantCalendarMonthKey(date, resolvedTimezone);
  const monthsIn = ({ start, end }: DateRange) =>
    new Set([start, new Date((start.getTime() + end.getTime()) / 2), end].map(instantMonthKey));

  // The month is derived from an instant, so a later zone change re-reads it in the new zone.
  const [anchorDate, setAnchorDate] = useState<Date | null>(null);
  const monthAnchor = anchorDate ?? initialDate ?? null;
  const activeMonth = monthAnchor ? instantMonthKey(monthAnchor) : null;
  // Only the agenda runs past the days a month is padded with.
  const shownMonths =
    monthAnchor && view === "agenda"
      ? [...monthsIn(getTimezoneAwareCalendarDateRange({ baseDate: monthAnchor, view, timezone: resolvedTimezone }))]
      : activeMonth
        ? [activeMonth]
        : [];

  const queryClient = useQueryClient();
  const eventsQuery = useQueries({
    queries: shownMonths.map((month) => ({
      ...monthEventsQueryOptions(month, resolvedTimezone, cacheTimeout),
      enabled: autoRefetch,
      // useApiRecovered reads it again after a reconnect, which would otherwise ask twice.
      refetchOnReconnect: false,
    })),
    combine: combineMonths,
  });

  // Prefetch adjacent months on idle.
  useEffect(() => {
    if (!activeMonth || preloadMonthsAhead <= 0) return;

    const [year = NaN, month = NaN] = activeMonth.split("-").map(Number);
    const center = wallClockToUtc(
      new Date(year, month - 1, 15),
      12,
      0,
      resolvedTimezone,
    );

    const runPrefetch = () => {
      for (const range of buildViewPrefetchRanges(
        center,
        resolvedTimezone,
      )) {
        const midpoint = new Date(
          (range.start.getTime() + range.end.getTime()) / 2,
        );
        prefetchMonth(queryClient, formatInstantCalendarMonthKey(midpoint, resolvedTimezone), resolvedTimezone, cacheTimeout);
      }
    };

    if ("requestIdleCallback" in window) {
      const idleId = window.requestIdleCallback(runPrefetch, {
        timeout: 500,
      });
      return () => {
        if ("cancelIdleCallback" in window) {
          window.cancelIdleCallback(idleId);
        }
      };
    }

    const timeoutId = setTimeout(runPrefetch, 0);
    return () => clearTimeout(timeoutId);
  }, [activeMonth, cacheTimeout, preloadMonthsAhead, queryClient, resolvedTimezone]);

  /** Follows the calendar's date (CalendarProvider's onCurrentDateChange); the latest date decides the month, also after a zone change. */
  const setMonth = (date: Date) => setAnchorDate(date);

  const refetchEvents = async (dateRange?: DateRange) => {
    if (dateRange) {
      const midpoint = new Date(
        (dateRange.start.getTime() + dateRange.end.getTime()) / 2,
      );
      setMonth(midpoint);
    } else {
      await eventsQuery.refetch();
    }
  };

  /** The weeks an open mini calendar shows, which can be in another month than the calendar itself. */
  const miniCalendarRangeRef = useRef<DateRange | null>(null);

  /** Reads the months on screen again; the other loaded ones once they are shown. */
  const rereadShownMonths = async () => {
    const beside = miniCalendarRangeRef.current ? monthsIn(miniCalendarRangeRef.current) : new Set<string>();
    for (const month of shownMonths) beside.delete(month);
    // A month that never loaded would wait for the answer to its request from before the outage.
    await queryClient.cancelQueries({ queryKey: EVENTS_QUERY_KEY });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY }),
      ...Array.from(beside, (month) =>
        queryClient.prefetchQuery(monthEventsQueryOptions(month, resolvedTimezone, cacheTimeout)),
      ),
    ]);
  };

  const prefetchRange = (range: DateRange) => {
    const midpoint = new Date(
      (range.start.getTime() + range.end.getTime()) / 2,
    );
    prefetchMonth(queryClient, instantMonthKey(midpoint), resolvedTimezone, cacheTimeout);
  };

  const subscribeToCachedEvents = (onChange: () => void) => {
    const unsubscribe = watchCachedEvents(queryClient, resolvedTimezone, onChange);
    return () => {
      miniCalendarRangeRef.current = null;
      unsubscribe();
    };
  };

  /** Merges every cached month the range touches (a six-week grid spans up to three), so each month query stays narrow. */
  const getCachedEventsForRange = (range: DateRange): CalendarEvent[] | undefined => {
    miniCalendarRangeRef.current = range;
    const byId = new Map<string, CalendarEvent>();
    for (const month of monthsIn(range)) {
      const cached = queryClient.getQueryData<CalendarEvent[]>(
        webQueryKeys.monthEvents(month, resolvedTimezone),
      );
      for (const event of cached ?? []) byId.set(event.id, event);
    }
    return [...byId.values()];
  };

  return {
    events: eventsQuery.events,
    // isLoading is false for disabled queries, so the overlay would dismiss before the first month fetch starts.
    eventsLoading: !activeMonth || eventsQuery.isPending,
    /** A month on screen was never loaded; one that was stays on screen when reading it again fails. */
    eventsFailed: eventsQuery.isLoadingError,
    subscribeToCachedEvents,
    setMonth,
    refetchEvents,
    rereadShownMonths,
    prefetchRange,
    getCachedEventsForRange,
  };
}
