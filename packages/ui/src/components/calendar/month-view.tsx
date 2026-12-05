"use client";

import React, { useMemo, useSyncExternalStore } from "react";
import {
  getMonthGridWeeks,
  resolveTimezone,
  utcToPickerDate,
  type TimeFormat,
} from "@workspace/calendar-core";
import { addDays, format, getWeek, startOfWeek } from "date-fns";

import { MonthDayCell } from "./month-day-cell";
import {
  getAllEventsForDay,
  getEventsForDay,
  getSpanningEventsForDay,
  sortEvents,
} from "./utils";
import { EventGap, EventHeight } from "./constants";
import { CalendarEvent } from "./types";
import { useEventVisibility } from "../../hooks/use-event-visibility";

interface MonthViewProps {
  currentDate: Date;
  events: CalendarEvent[];
  onEventSelect: (event: CalendarEvent) => void;
  onEventCreate: (startTime: Date) => void;
  showWeekNumbers?: boolean;
  compactView?: boolean;
  timeFormat: TimeFormat;
  weekStartDay?: number;
  workingDays?: number[];
  timezone?: string;
  onEventEdit?: (event: CalendarEvent) => void;
  onEventDelete?: (event: CalendarEvent) => void;
  onEventView?: (event: CalendarEvent) => void;
}

const subscribeToNothing = () => () => {};

export function MonthView({
  currentDate,
  events,
  onEventSelect,
  onEventCreate,
  showWeekNumbers = false,
  compactView = false,
  timeFormat,
  weekStartDay = 0,
  workingDays = [1, 2, 3, 4, 5],
  timezone,
  onEventEdit,
  onEventDelete,
  onEventView,
}: MonthViewProps) {
  const resolvedTimezone = resolveTimezone(timezone);
  const calendarDay = useMemo(
    () => utcToPickerDate(currentDate, resolvedTimezone),
    [currentDate, resolvedTimezone],
  );
  const weeks = useMemo(
    () => getMonthGridWeeks(calendarDay, weekStartDay),
    [calendarDay, weekStartDay],
  );

  const weekdays = useMemo(() => {
    return Array.from({ length: 7 }).map((_, i) => {
      const date = addDays(
        startOfWeek(new Date(), {
          weekStartsOn: weekStartDay as 0 | 1 | 2 | 3 | 4 | 5 | 6,
        }),
        i,
      );
      return format(date, "EEE");
    });
  }, [weekStartDay]);

  const isMounted = useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  );
  const { contentRef, getVisibleEventCount } = useEventVisibility({
    eventHeight: compactView ? Math.round(EventHeight * 0.75) : EventHeight,
    eventGap: compactView ? Math.round(EventGap * 0.5) : EventGap,
  });

  type DayBuckets = {
    dayEvents: CalendarEvent[];
    spanningEvents: CalendarEvent[];
    allEvents: CalendarEvent[];
    sortedAllDay: CalendarEvent[];
  };

  const bucketsByDay = useMemo(() => {
    const map = new Map<string, DayBuckets>();
    for (const week of weeks) {
      for (const day of week) {
        if (!day) continue;
        const dayEvents = getEventsForDay(events, day, resolvedTimezone);
        const spanningEvents = getSpanningEventsForDay(
          events,
          day,
          resolvedTimezone,
        );
        map.set(day.toISOString(), {
          dayEvents,
          spanningEvents,
          allEvents: getAllEventsForDay(events, day, resolvedTimezone),
          sortedAllDay: sortEvents(
            [...spanningEvents, ...dayEvents],
            resolvedTimezone,
          ),
        });
      }
    }
    return map;
  }, [events, resolvedTimezone, weeks]);

  return (
    <div data-slot="month-view" className="contents">
      <div
        className={`grid ${showWeekNumbers ? "grid-cols-8" : "grid-cols-7"} border-b border-border/80 pe-[var(--calendar-room,0px)]`}
      >
        {showWeekNumbers && (
          <div className="py-2.5 text-center text-xs text-muted-foreground sm:text-sm">
            W
          </div>
        )}
        {weekdays.map((day) => (
          <div
            key={day}
            className="py-2.5 text-center text-xs text-muted-foreground sm:text-sm"
          >
            {day}
          </div>
        ))}
      </div>
      <div className="grid flex-1 auto-rows-fr pe-[var(--calendar-room,0px)]">
        {weeks.map((week, weekIndex) => {
          const weekStart = week[0];
          if (!weekStart) return null;
          return (
            <div
              key={weekStart.toISOString()}
              className={`grid ${showWeekNumbers ? "grid-cols-8" : "grid-cols-7"} [&:last-child>*]:border-b-0`}
            >
              {showWeekNumbers && (
                <div className="flex border-r border-b border-border/80 items-center justify-center">
                  <span className="text-muted-foreground text-xs font-medium tabular-nums">
                    {getWeek(weekStart)}
                  </span>
                </div>
              )}
              {week.map((day, dayIndex) => {
                if (!day) return null;
                const buckets = bucketsByDay.get(day.toISOString());
                if (!buckets) return null;

                return (
                  <MonthDayCell
                    key={day.toString()}
                    day={day}
                    currentDate={calendarDay}
                    buckets={buckets}
                    weekIndex={weekIndex}
                    dayIndex={dayIndex}
                    isMounted={isMounted}
                    compactView={compactView}
                    timeFormat={timeFormat}
                    workingDays={workingDays}
                    timezone={timezone}
                    resolvedTimezone={resolvedTimezone}
                    contentRef={contentRef}
                    getVisibleEventCount={getVisibleEventCount}
                    onEventSelect={onEventSelect}
                    onEventCreate={onEventCreate}
                    onEventEdit={onEventEdit}
                    onEventDelete={onEventDelete}
                    onEventView={onEventView}
                  />
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
