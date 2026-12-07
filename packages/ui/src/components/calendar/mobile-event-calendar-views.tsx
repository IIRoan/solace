"use client";

import type { TimeFormat } from "@workspace/calendar-core";
import { AgendaView } from "./agenda-view";
import { DayView } from "./day-view";
import { MobileThreeDayView } from "./mobile-three-day-view";
import { MonthView } from "./month-view";
import type { CalendarEvent, CalendarView } from "./types";

export function MobileEventCalendarViews({
  compactView,
  currentDate,
  events,
  onEventCreate,
  onEventSelect,
  showWeekNumbers,
  timeFormat,
  timezone,
  view,
  weekStartDay,
  workingDays,
}: {
  compactView?: boolean;
  currentDate: Date;
  events: CalendarEvent[];
  onEventCreate: (startTime: Date, endTime?: Date) => void;
  onEventSelect: (event: CalendarEvent) => void;
  showWeekNumbers?: boolean;
  timeFormat: TimeFormat;
  timezone?: string;
  view: CalendarView;
  weekStartDay?: number;
  workingDays?: number[];
}) {
  const shared = {
    currentDate,
    events,
    onEventCreate,
    onEventSelect,
    timeFormat,
    timezone,
  };
  return (
    <div className="relative min-h-0 flex-1">
      {view === "month" && (
        <div className="absolute inset-0 flex flex-col overflow-y-auto">
          <MonthView
            {...shared}
            showWeekNumbers={showWeekNumbers}
            compactView={compactView}
            weekStartDay={weekStartDay}
            workingDays={workingDays}
          />
        </div>
      )}
      {(view === "week" || view === "3day") && (
        <div className="absolute inset-0">
          <MobileThreeDayView {...shared} span={view} weekStartDay={weekStartDay} />
        </div>
      )}
      {view === "day" && <DayView {...shared} compactView={compactView} />}
      {view === "agenda" && <AgendaView {...shared} />}
    </div>
  );
}
