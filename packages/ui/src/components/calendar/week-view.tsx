"use client";

import React, { useMemo, useRef } from "react";
import {
  getWeekCalendarDays,
  resolveTimezone,
  type TimeFormat,
} from "@workspace/calendar-core";

import { AllDayEventRow } from "./all-day-event-row";
import { WeekViewDayHeaders } from "./week-view-day-headers";
import { WeekViewTimeGrid } from "./week-view-time-grid";
import { getTimedTimelineEventsForDay } from "./utils";
import { StartHour, WeekCellsHeight } from "./constants";
import { useTimelineStartScroll } from "./use-timeline-start-scroll";
import { CalendarEvent } from "./types";
import { useCurrentTimeIndicator } from "../../hooks/use-current-time-indicator";
import { layoutTimelineEvents } from "./timeline-layout";

interface WeekViewProps {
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
  weekStartDay?: number;
  workingDays?: number[];
  timezone?: string;
  onEventEdit?: (event: CalendarEvent) => void;
  onEventDelete?: (event: CalendarEvent) => void;
  onEventView?: (event: CalendarEvent) => void;
}

export const WeekView = React.memo(function WeekView({
  currentDate,
  events,
  onEventSelect,
  onEventCreate,
  timeFormat,
  weekStartDay = 0,
  timezone,
  onEventEdit,
  onEventDelete,
  onEventView,
}: WeekViewProps) {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const resolvedTimezone = resolveTimezone(timezone);
  const days = useMemo(
    () => getWeekCalendarDays(currentDate, weekStartDay, resolvedTimezone),
    [currentDate, weekStartDay, resolvedTimezone],
  );

  const processedDayEvents = useMemo(() => {
    return days.map((day) => {
      const dayEvents = getTimedTimelineEventsForDay(
        events,
        day,
        resolvedTimezone,
        { excludeMultiDay: true },
      );

      dayEvents.sort((left, right) => {
        return (
          new Date(left.start).getTime() - new Date(right.start).getTime()
        );
      });

      return layoutTimelineEvents(dayEvents, day, {
        cellHeight: WeekCellsHeight,
        startHour: StartHour,
        widthStrategy: "no-overflow",
        timezone: resolvedTimezone,
      });
    });
  }, [days, events, resolvedTimezone]);

  const handleEventClick = (event: CalendarEvent, mouseEvent: React.MouseEvent) => {
    mouseEvent.stopPropagation();
    onEventSelect(event);
  };

  const { currentTimePosition, currentTimeVisible } = useCurrentTimeIndicator(
    days,
    resolvedTimezone,
  );

  useTimelineStartScroll(scrollContainerRef, currentDate);

  const handlers = {
    onEventClick: handleEventClick,
    onEventCreate,
    onEventDelete,
    onEventEdit,
    onEventView,
  };

  return (
    <div
      data-slot="week-view"
      className="absolute inset-0 flex flex-col bg-card"
    >
      <WeekViewDayHeaders
        currentDate={currentDate}
        days={days}
        timezone={resolvedTimezone}
      />
      <AllDayEventRow
        columnTemplate="var(--calendar-hours-width) repeat(7, minmax(0, 1fr))"
        days={days}
        events={events}
        handlers={handlers}
        timezone={resolvedTimezone}
        timeFormat={timeFormat}
      />
      <WeekViewTimeGrid
        currentTimePosition={currentTimePosition}
        currentTimeVisible={currentTimeVisible}
        days={days}
        handlers={handlers}
        processedDayEvents={processedDayEvents}
        scrollRef={scrollContainerRef}
        timeFormat={timeFormat}
        timezone={resolvedTimezone}
      />
    </div>
  );
});
