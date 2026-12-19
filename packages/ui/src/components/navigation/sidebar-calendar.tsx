"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  format,
  isSameDay,
  isSameMonth,
  addMonths,
  subMonths,
} from "date-fns";
import {
  getPaddedCalendarMonthRange,
  isTodayInTimezone,
  resolveTimezone,
  utcToPickerDate,
  wallClockToUtc,
} from "@workspace/calendar-core";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCalendarContext } from "@workspace/ui/components/calendar/calendar-context";
import { CalendarEvent } from "@workspace/ui/components/calendar/types";
import { resolveInlineColorValue } from "@workspace/ui/components/calendar/utils";
import { cn } from "@workspace/ui/lib/utils";
import { useHorizontalSwipeGesture } from "@workspace/ui/hooks/use-horizontal-swipe-gesture";
import { useMiniCalendarMonthData } from "@workspace/ui/hooks/use-mini-calendar-month-data";
import { usePrefersReducedMotion } from "@workspace/ui/hooks/use-prefers-reduced-motion";
import { MOTION_EASING, slideFadeIn } from "@workspace/ui/lib/motion";

interface SidebarCalendarProps {
  subscribeToCachedEvents?: (onChange: () => void) => () => void;
  getCachedEventsForRange?: (range: {
    start: Date;
    end: Date;
  }) => CalendarEvent[] | undefined;
  prefetchRange?: (range: { start: Date; end: Date }) => void;
  onDateSelect?: (date: Date) => void;
  className?: string;
  isMobile?: boolean;
  weekStartDay?: number;
  timezone?: string;
}

const WEEKDAY_LABELS = ["S", "M", "T", "W", "T", "F", "S"];

export function SidebarCalendar({
  getCachedEventsForRange,
  subscribeToCachedEvents,
  prefetchRange,
  onDateSelect,
  className,
  isMobile = false,
  weekStartDay = 1,
  timezone,
}: SidebarCalendarProps) {
  const { currentDate, setCurrentDate, calendars, getVisibleCalendars } =
    useCalendarContext();
  const resolvedTimezone = resolveTimezone(timezone);
  const selectedDay = useMemo(
    () => utcToPickerDate(currentDate, resolvedTimezone),
    [currentDate, resolvedTimezone],
  );
  // A browsed month holds only until the selected date or zone changes.
  const [browsedMonth, setBrowsedMonth] = useState<{
    selectedDay: Date;
    month: Date;
  } | null>(null);
  const calendarMonth =
    browsedMonth?.selectedDay === selectedDay ? browsedMonth.month : selectedDay;
  const slideDirectionRef = useRef<1 | -1>(1);
  const containerRef = useRef<HTMLDivElement>(null);
  const monthStageRef = useRef<HTMLDivElement>(null);
  const swipeLockRef = useRef(false);
  const shouldReduceMotion = usePrefersReducedMotion();

  const visibleCalendarIds = useMemo(
    () => new Set(getVisibleCalendars().map((calendar) => calendar.id)),
    [getVisibleCalendars],
  );

  const weekdayLabels = WEEKDAY_LABELS.map(
    (_, index) => WEEKDAY_LABELS[(weekStartDay + index) % 7],
  );
  const { grid, dayEventsMap, monthKey, toDayKey } = useMiniCalendarMonthData({
    calendarMonth,
    calendars,
    visibleCalendarIds,
    getCachedEventsForRange,
    subscribeToCachedEvents,
    prefetchRange,
    weekStartDay,
    timezone: resolvedTimezone,
  });

  const goToPreviousMonth = () => {
    if (swipeLockRef.current) return;
    swipeLockRef.current = true;
    slideDirectionRef.current = -1;
    setBrowsedMonth({ selectedDay, month: subMonths(calendarMonth, 1) });
    window.setTimeout(() => {
      swipeLockRef.current = false;
    }, 100);
  };

  const goToNextMonth = () => {
    if (swipeLockRef.current) return;
    swipeLockRef.current = true;
    slideDirectionRef.current = 1;
    setBrowsedMonth({ selectedDay, month: addMonths(calendarMonth, 1) });
    window.setTimeout(() => {
      swipeLockRef.current = false;
    }, 100);
  };

  const hoverPrefetchRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prefetchMonth = (month: Date) => {
    if (!prefetchRange) return;
    prefetchRange(getPaddedCalendarMonthRange(month, 0, resolvedTimezone));
  };
  const schedulePrefetch = (month: Date) => {
    if (hoverPrefetchRef.current) clearTimeout(hoverPrefetchRef.current);
    hoverPrefetchRef.current = setTimeout(() => prefetchMonth(month), 80);
  };
  const cancelPrefetch = () => {
    if (hoverPrefetchRef.current) clearTimeout(hoverPrefetchRef.current);
  };

  const goToToday = () => {
    const now = new Date();
    const today = utcToPickerDate(now, resolvedTimezone);
    const isGoingForward = today.getTime() >= calendarMonth.getTime();
    slideDirectionRef.current = isGoingForward ? 1 : -1;
    setCurrentDate(now);
    onDateSelect?.(now);
  };

  useHorizontalSwipeGesture(containerRef, {
    onSwipeLeft: goToNextMonth,
    onSwipeRight: goToPreviousMonth,
    threshold: 40,
  });

  useLayoutEffect(() => {
    const node = monthStageRef.current;
    if (shouldReduceMotion || !node) {
      return;
    }

    const animation = slideFadeIn(
      node,
      { x: slideDirectionRef.current > 0 ? 18 : -18 },
      { duration: 180, easing: MOTION_EASING.soft },
    );
    return () => animation?.cancel();
  }, [monthKey, shouldReduceMotion]);

  return (
    <div ref={containerRef} className={cn("w-full", className)}>
      <div className="mb-1 flex h-9 w-full items-center justify-between">
        <button
          type="button"
          onClick={goToToday}
          aria-label={`${format(calendarMonth, "MMMM yyyy")}, go to today`}
          className="cursor-pointer rounded-md text-left text-[15.5px] font-semibold text-foreground outline-none hover:text-accent focus-visible:ring-2 focus-visible:ring-ring"
        >
          {format(calendarMonth, "MMMM yyyy")}
        </button>
        <div className="flex items-center">
          <button
            type="button"
            onClick={goToPreviousMonth}
            onMouseEnter={() => schedulePrefetch(subMonths(calendarMonth, 1))}
            onMouseLeave={cancelPrefetch}
            className="tap-target flex size-[34px] cursor-pointer items-center justify-center rounded-[10px] text-muted-foreground transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            aria-label="Previous month"
          >
            <ChevronLeft size={16} strokeWidth={2} />
          </button>
          <button
            type="button"
            onClick={goToNextMonth}
            onMouseEnter={() => schedulePrefetch(addMonths(calendarMonth, 1))}
            onMouseLeave={cancelPrefetch}
            className="tap-target flex size-[34px] cursor-pointer items-center justify-center rounded-[10px] text-muted-foreground transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            aria-label="Next month"
          >
            <ChevronRight size={16} strokeWidth={2} />
          </button>
        </div>
      </div>

      <div className="relative overflow-hidden">
        <div key={monthKey} ref={monthStageRef}>
          <div className="mb-1 grid grid-cols-7 gap-1" aria-hidden>
            {weekdayLabels.map((label, index) => (
              <div
                key={`${label}-${index}`}
                className="flex h-[30px] items-center justify-center text-[13px] text-muted-foreground"
              >
                {label}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1">
            {grid.days.map((day) => {
              const isSelected = isSameDay(day, selectedDay);
              const isCurrentMonth = isSameMonth(day, calendarMonth);
              const isCurrentDay = isTodayInTimezone(day, resolvedTimezone);
              const dayEvents = dayEventsMap.get(toDayKey(day)) || [];

              return (
                <button
                  type="button"
                  key={day.toISOString()}
                  aria-label={format(day, "EEEE, MMMM d, yyyy")}
                  aria-current={isCurrentDay ? "date" : undefined}
                  aria-pressed={isSelected}
                  onClick={() => {
                    const date = wallClockToUtc(day, 12, 0, resolvedTimezone);
                    setCurrentDate(date);
                    onDateSelect?.(date);
                  }}
                  onMouseEnter={() => schedulePrefetch(day)}
                  onMouseLeave={cancelPrefetch}
                  className={cn(
                    "relative flex cursor-pointer items-center justify-center rounded-[10px] text-sm tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    isMobile ? "h-11" : "h-9",
                    isCurrentDay
                      ? "bg-accent font-[650] text-accent-foreground"
                      : isSelected
                        ? "bg-muted font-semibold text-foreground"
                        : isCurrentMonth
                          ? "text-foreground/90 hover:bg-hover/60"
                          : "text-muted-foreground hover:bg-hover/60",
                  )}
                >
                  {format(day, "d")}
                  {dayEvents.length > 0 && (
                    <span aria-hidden className="absolute bottom-1 flex gap-[3px]">
                      {dayEvents.slice(0, 3).map((event, i) => (
                        <span
                          key={`${event.id || "event"}-${i}`}
                          className={cn("size-1 rounded-full", isCurrentDay && "bg-accent-foreground")}
                          style={{
                            backgroundColor: isCurrentDay
                              ? undefined
                              : resolveInlineColorValue(event.color),
                          }}
                        />
                      ))}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
