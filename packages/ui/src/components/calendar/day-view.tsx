"use client";

import React, { useMemo, useRef } from "react";
import type { TimeFormat } from "@workspace/calendar-core";
import {
  getTimedTimelineEventsForDay,
  resolveTimezone,
  utcToPickerDate,
  wallClockToUtc,
} from "@workspace/calendar-core";
import { AllDayEventRow } from "./all-day-event-row";
import { DraggableEvent } from "./draggable-event";
import { DroppableCell } from "./droppable-cell";
import { EventResizeHandles } from "./event-resize-handle";
import { TimeGridSelection } from "./time-grid-selection";
import { useTimeGridPointerRange } from "./use-time-grid-pointer-range";
import { WeekCellsHeight, StartHour } from "./constants";
import { useTimelineStartScroll } from "./use-timeline-start-scroll";
import { CalendarEvent } from "./types";
import { useCurrentTimeIndicator } from "../../hooks/use-current-time-indicator";
import { cn } from "../../lib/utils";
import { CurrentTimeIndicator } from "./current-time-indicator";
import { layoutTimelineEvents } from "./timeline-layout";
import { WeekViewDayHeaders } from "./week-view-day-headers";
import { WEEK_HOUR_VALUES, formatWeekHourLabel } from "./week-view-hours";

interface DayViewProps {
  currentDate: Date;
  events: CalendarEvent[];
  onEventSelect: (event: CalendarEvent) => void;
  onEventCreate: (
    startTime: Date,
    endTime?: Date,
    anchor?: { x: number; y: number },
  ) => void;
  compactView?: boolean;
  timeFormat: TimeFormat;
  timezone?: string;
  workingDays?: number[];
  onEventEdit?: (event: CalendarEvent) => void;
  onEventDelete?: (event: CalendarEvent) => void;
  onEventView?: (event: CalendarEvent) => void;
}

export function DayView({
  currentDate,
  events,
  onEventSelect,
  onEventCreate,
  compactView = false,
  timeFormat,
  timezone,
  onEventEdit,
  onEventDelete,
  onEventView,
}: DayViewProps) {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const resolvedTimezone = resolveTimezone(timezone);
  const calendarDay = useMemo(
    () => utcToPickerDate(currentDate, resolvedTimezone),
    [currentDate, resolvedTimezone],
  );
  const days = useMemo(() => [calendarDay], [calendarDay]);

  const positionedEvents = useMemo(() => {
    return layoutTimelineEvents(
      getTimedTimelineEventsForDay(events, calendarDay, resolvedTimezone, {
        excludeMultiDay: true,
      }),
      calendarDay,
      {
        cellHeight: WeekCellsHeight,
        startHour: StartHour,
        sortByDurationOnTie: true,
        widthStrategy: "desktop-cascade",
        timezone: resolvedTimezone,
      },
    );
  }, [calendarDay, events, resolvedTimezone]);

  const handleEventClick = (event: CalendarEvent, e: React.MouseEvent) => {
    e.stopPropagation();
    onEventSelect(event);
  };

  const { currentTimePosition, currentTimeVisible } = useCurrentTimeIndicator(
    days,
    resolvedTimezone,
  );

  useTimelineStartScroll(scrollContainerRef, currentDate);
  const pointer = useTimeGridPointerRange({
    timezone: resolvedTimezone,
    onCreate: onEventCreate,
  });

  const handlers = {
    onEventClick: handleEventClick,
    onEventCreate,
    onEventDelete,
    onEventEdit,
    onEventView,
  };

  return (
    <div
      data-slot="day-view"
      className="absolute inset-0 flex flex-col bg-card"
    >
      <WeekViewDayHeaders
        currentDate={currentDate}
        days={days}
        timezone={resolvedTimezone}
      />
      <AllDayEventRow
        columnTemplate="var(--calendar-hours-width) minmax(0, 1fr)"
        days={days}
        events={events}
        handlers={handlers}
        timezone={resolvedTimezone}
        timeFormat={timeFormat}
      />

      <div
        ref={scrollContainerRef}
        // Focusable so keyboard users can scroll an empty day (WCAG 2.1.1).
        role="region"
        aria-label="Day schedule"
        tabIndex={0}
        className="grid flex-1 grid-cols-[var(--calendar-hours-width)_1fr] overflow-y-auto pe-[var(--calendar-room,0px)] [scrollbar-gutter:stable] relative min-h-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <div>
          {WEEK_HOUR_VALUES.map((hourValue) => (
            <div
              key={hourValue}
              className="relative h-[var(--week-cells-height)]"
            >
              {hourValue > StartHour && (
                <span className="absolute -top-3 left-0 flex h-6 w-full items-center justify-end pe-2 text-[11px] text-muted-foreground tabular-nums sm:pe-3 sm:text-[13px]">
                  {formatWeekHourLabel(hourValue, timeFormat)}
                </span>
              )}
            </div>
          ))}
        </div>

        <div {...pointer.columnProps(calendarDay)} className="relative border-l border-border/80 select-none">
          {positionedEvents.map((positionedEvent) => (
            <div
              key={positionedEvent.event.id}
              className="absolute z-10 pr-[5px] pb-[3px] pl-1"
              style={{
                top: `${positionedEvent.top}px`,
                height: `${positionedEvent.height}px`,
                left: `${positionedEvent.left * 100}%`,
                width: `${positionedEvent.width * 100}%`,
                zIndex: positionedEvent.zIndex,
              }}
            >
              <div className="h-full w-full">
                <DraggableEvent
                  event={positionedEvent.event}
                  view="day"
                  onClick={(e) => handleEventClick(positionedEvent.event, e)}
                  showTime
                  height={positionedEvent.height}
                  timeFormat={timeFormat}
                  timezone={timezone}
                  onEdit={onEventEdit}
                  onDelete={onEventDelete}
                  onView={onEventView}
                />
              </div>
              <EventResizeHandles
                event={positionedEvent.event}
                onResizeStart={(pointerEvent, edge) =>
                  pointer.startResize(
                    pointerEvent,
                    positionedEvent.event,
                    edge,
                    calendarDay,
                  )
                }
              />
            </div>
          ))}
          {pointer.selection ? (
            <TimeGridSelection
              startQuarter={pointer.selection.startQuarter}
              endQuarter={pointer.selection.endQuarter}
            />
          ) : null}

          {currentTimeVisible && (
            <CurrentTimeIndicator position={currentTimePosition} />
          )}

          {WEEK_HOUR_VALUES.map((hourValue) => {
            return (
              <div
                key={hourValue}
                className="relative h-[var(--week-cells-height)] border-b border-border/60 last:border-b-0"
              >
                {[0, 1, 2, 3].map((quarter) => {
                  const quarterHourTime = hourValue + quarter * 0.25;
                  return (
                    <DroppableCell
                      key={quarter}
                      id={`day-cell-h${hourValue}-q${quarter}`}
                      date={calendarDay}
                      time={quarterHourTime}
                      className={cn(
                        "absolute h-[calc(var(--week-cells-height)/4)] w-full",
                        quarter === 0 && "top-0",
                        quarter === 1 &&
                          "top-[calc(var(--week-cells-height)/4)]",
                        quarter === 2 &&
                          "top-[calc(var(--week-cells-height)/4*2)]",
                        quarter === 3 &&
                          "top-[calc(var(--week-cells-height)/4*3)]",
                      )}
                      onClick={() => {
                        onEventCreate(
                          wallClockToUtc(
                            calendarDay,
                            hourValue,
                            quarter * 15,
                            resolvedTimezone,
                          ),
                        );
                      }}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
