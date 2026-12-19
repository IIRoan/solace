"use client";

import type { TimeFormat } from "@workspace/calendar-core";
import type { Ref } from "react";

import { AgendaView } from "./agenda-view";
import { DayView } from "./day-view";
import { MobileThreeDayView } from "./mobile-three-day-view";
import { MonthView } from "./month-view";
import { WeekView } from "./week-view";
import type { CalendarEvent, CalendarView } from "./types";

type EventCalendarViewStageProps = {
  compactView?: boolean;
  currentDate: Date;
  events: CalendarEvent[];
  onEventCreate: (
    startTime: Date,
    endTime?: Date,
    anchor?: { x: number; y: number },
  ) => void;
  onEventSelect: (event: CalendarEvent) => void;
  showWeekNumbers?: boolean;
  stageKey: string;
  stageRef: Ref<HTMLDivElement>;
  timeFormat: TimeFormat;
  timezone?: string;
  view: CalendarView;
  weekStartDay?: number;
  workingDays?: number[];
};

export function EventCalendarViewStage({
  compactView,
  currentDate,
  events,
  onEventCreate,
  onEventSelect,
  showWeekNumbers,
  stageKey,
  stageRef,
  timeFormat,
  timezone,
  view,
  weekStartDay,
  workingDays,
}: EventCalendarViewStageProps) {
  const sharedViewProps = {
    currentDate,
    events,
    onEventSelect,
    onEventCreate,
    timeFormat,
    timezone,
  };

  return (
    <div className="flex flex-1 flex-col relative min-h-0 overflow-hidden">
      <div
        key={stageKey}
        ref={stageRef}
        style={{
          position: "absolute",
          inset: 0,
          display: "flex",
          flexDirection: "column",
        }}
      >
        {view === "month" && (
          <MonthView
            {...sharedViewProps}
            showWeekNumbers={showWeekNumbers}
            weekStartDay={weekStartDay}
            compactView={compactView}
            workingDays={workingDays}
          />
        )}
        {view === "week" && (
          <WeekView
            {...sharedViewProps}
            weekStartDay={weekStartDay}
          />
        )}
        {view === "day" && <DayView {...sharedViewProps} />}
        {view === "3day" && (
          <div className="absolute inset-0 min-h-0">
            <MobileThreeDayView
              currentDate={currentDate}
              events={events}
              onEventSelect={onEventSelect}
              onEventCreate={onEventCreate}
              timeFormat={timeFormat}
              timezone={timezone}
            />
          </div>
        )}
        {view === "agenda" && (
          <AgendaView
            currentDate={currentDate}
            events={events}
            onEventSelect={onEventSelect}
            onEventCreate={onEventCreate}
            timeFormat={timeFormat}
            timezone={timezone}
          />
        )}
      </div>
    </div>
  );
}
