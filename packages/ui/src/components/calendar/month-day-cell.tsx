"use client";

import React from "react";
import {
  getWorkingDayShade,
  isTodayInTimezone,
  wallClockToUtc,
  type TimeFormat,
} from "@workspace/calendar-core";
import { format, isSameMonth } from "date-fns";

import { Popover, PopoverContent, PopoverTrigger } from "@workspace/ui/components/ui/popover";
import { DraggableEvent } from "./draggable-event";
import { DroppableCell } from "./droppable-cell";
import { EventItem } from "./event-item";
import {
  getEventSegmentForCalendarDay,
  sortEvents,
  type MonthDayBuckets,
} from "./utils";
import { EventHeight, DefaultStartHour } from "./constants";
import { CalendarEvent } from "./types";

const DAY_SHADE_CLASS = {
  workday: "bg-[var(--calendar-workday)]",
  weekend: "bg-[var(--calendar-weekend)]",
  none: "",
} as const;

type MonthDayCellProps = {
  day: Date;
  currentDate: Date;
  buckets: MonthDayBuckets;
  previousLaneCount: number;
  weekIndex: number;
  dayIndex: number;
  isMounted: boolean;
  compactView: boolean;
  timeFormat: TimeFormat;
  workingDays: number[];
  timezone: string | undefined;
  resolvedTimezone: string;
  contentRef: React.RefObject<HTMLDivElement | null>;
  getVisibleEventCount: (total: number) => number;
  onEventSelect: (event: CalendarEvent) => void;
  onEventCreate: (startTime: Date) => void;
};

export function MonthDayCell({
  day,
  currentDate,
  buckets,
  previousLaneCount,
  weekIndex,
  dayIndex,
  isMounted,
  compactView,
  timeFormat,
  workingDays,
  timezone,
  resolvedTimezone,
  contentRef,
  getVisibleEventCount,
  onEventSelect,
  onEventCreate,
}: MonthDayCellProps) {
  const { lanes, allEvents } = buckets;
  const isCurrentMonth = isSameMonth(day, currentDate);
  const shade = getWorkingDayShade(day.getDay(), workingDays);
  const cellId = `month-cell-${day.toISOString()}`;
  const isReferenceCell = weekIndex === 0 && dayIndex === 0;
  const visibleCount = isMounted ? getVisibleEventCount(lanes.length) : 0;
  const remainingCount = isMounted ? lanes.slice(visibleCount).filter(Boolean).length : 0;
  const isToday = isTodayInTimezone(day, resolvedTimezone);

  function handleEventClick(event: CalendarEvent, e: React.MouseEvent) {
    e.stopPropagation();
    onEventSelect(event);
  }

  return (
    <div
      className={`group border-r border-b border-border/80 transition-colors duration-150 last:border-r-0 hover:bg-hover/40 data-outside-cell:text-muted-foreground ${
        isCurrentMonth ? DAY_SHADE_CLASS[shade ?? "none"] : ""
      }`}
      data-today={isToday || undefined}
      data-outside-cell={!isCurrentMonth || undefined}
    >
      <DroppableCell
        id={cellId}
        date={day}
        onClick={() => {
          onEventCreate(
            wallClockToUtc(day, DefaultStartHour, 0, resolvedTimezone),
          );
        }}
      >
        <div
          aria-current={isToday ? "date" : undefined}
          className="mt-1 inline-flex h-[26px] min-w-[26px] items-center self-center px-1 justify-center rounded-lg text-sm tabular-nums group-data-today:bg-accent group-data-today:font-[650] group-data-today:text-accent-foreground"
        >
          {isToday && <span className="sr-only">Today, </span>}
          {format(day, "d")}
        </div>
        <div
          ref={isReferenceCell ? contentRef : null}
          className={`${
            compactView
              ? "min-h-[calc((var(--event-height)+var(--event-gap))*3)] sm:min-h-[calc((var(--event-height)+var(--event-gap))*4)] lg:min-h-[calc((var(--event-height)+var(--event-gap))*5)]"
              : "min-h-[calc((var(--event-height)+var(--event-gap))*2)] sm:min-h-[calc((var(--event-height)+var(--event-gap))*3)] lg:min-h-[calc((var(--event-height)+var(--event-gap))*4)]"
          }`}
        >
          {lanes.slice(0, visibleCount).map((event, lane) => {
            if (!event) {
              return <div key={`free-${lane}`} className="mt-[var(--event-gap)] h-[var(--event-height)]" />;
            }
            const { isFirstDay, isLastDay } = getEventSegmentForCalendarDay(
              event,
              day,
              resolvedTimezone,
            );

            if (!isFirstDay) {
              const isNamed = dayIndex === 0 || lane >= getVisibleEventCount(previousLaneCount);
              return (
                <EventItem
                  key={event.id}
                  onClick={(e) => handleEventClick(event, e)}
                  event={event}
                  view="month"
                  isFirstDay={isFirstDay}
                  isLastDay={isLastDay}
                  timeFormat={timeFormat}
                  timezone={timezone}
                >
                  {isNamed ? null : <></>}
                </EventItem>
              );
            }

            return (
              <DraggableEvent
                key={event.id}
                event={event}
                view="month"
                onClick={(e) => handleEventClick(event, e)}
                isFirstDay={isFirstDay}
                isLastDay={isLastDay}
                timeFormat={timeFormat}
                timezone={timezone}
              />
            );
          })}

          {remainingCount > 0 && (
            <Popover modal>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="focus-visible:border-ring focus-visible:ring-ring text-muted-foreground hover:text-foreground hover:bg-muted/50 mt-[var(--event-gap)] flex h-[var(--event-height)] w-full items-center overflow-hidden px-1 text-left text-[11px] tabular-nums transition-[color,background-color] duration-200 outline-none select-none focus-visible:ring-[3px] sm:px-2 sm:text-xs"
                  onClick={(e) => e.stopPropagation()}
                >
                  <span>
                    + {remainingCount}{" "}
                    <span className="max-sm:sr-only">more</span>
                  </span>
                </button>
              </PopoverTrigger>
              <PopoverContent
                align="center"
                className="max-w-52 p-3"
                style={
                  {
                    "--event-height": `${EventHeight}px`,
                  } as React.CSSProperties
                }
              >
                <div className="space-y-2">
                  <div className="text-sm font-medium">{format(day, "EEE d")}</div>
                  <div className="space-y-1">
                    {sortEvents(allEvents, resolvedTimezone).map((event) => {
                      const { isFirstDay, isLastDay } = getEventSegmentForCalendarDay(
                        event,
                        day,
                        resolvedTimezone,
                      );

                      return (
                        <EventItem
                          key={event.id}
                          onClick={(e) => handleEventClick(event, e)}
                          event={event}
                          view="month"
                          isFirstDay={isFirstDay}
                          isLastDay={isLastDay}
                          timeFormat={timeFormat}
                          timezone={timezone}
                        />
                      );
                    })}
                  </div>
                </div>
              </PopoverContent>
            </Popover>
          )}
        </div>
      </DroppableCell>
    </div>
  );
}
