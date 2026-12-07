"use client";

import { useMemo } from "react";
import { Calendar as CalendarIcon, Plus } from "lucide-react";
import { addDays, format } from "date-fns";
import {
  isTodayInTimezone,
  resolveTimezone,
  utcToPickerDate,
  wallClockToUtc,
  type TimeFormat,
} from "@workspace/calendar-core";

import { Button } from "../ui/button";
import { AgendaDaysToShow, DefaultStartHour } from "./constants";
import { CalendarEvent } from "./types";
import { EventItem } from "./event-item";
import { getAgendaEventsForDay } from "./utils";
import { cn } from "../../lib/utils";

interface AgendaViewProps {
  currentDate: Date;
  events: CalendarEvent[];
  onEventSelect: (event: CalendarEvent) => void;
  onEventCreate?: (startTime: Date) => void;
  timeFormat: TimeFormat;
  timezone?: string;
  onEventEdit?: (event: CalendarEvent) => void;
  onEventDelete?: (event: CalendarEvent) => void;
  onEventView?: (event: CalendarEvent) => void;
}

export function AgendaView({
  currentDate,
  events,
  onEventSelect,
  onEventCreate,
  timeFormat,
  timezone,
  onEventEdit,
  onEventDelete,
  onEventView,
}: AgendaViewProps) {
  const resolvedTimezone = resolveTimezone(timezone);
  const firstDay = useMemo(
    () => utcToPickerDate(currentDate, resolvedTimezone),
    [currentDate, resolvedTimezone],
  );
  const days = useMemo(() => {
    return Array.from({ length: AgendaDaysToShow }, (_, i) =>
      addDays(firstDay, i),
    );
  }, [firstDay]);

  const handleEventClick = (event: CalendarEvent, e: React.MouseEvent) => {
    e.stopPropagation();
    onEventSelect(event);
  };

  const hasEvents = days.some(
    (day) => getAgendaEventsForDay(events, day, resolvedTimezone).length > 0,
  );

  return (
    <div className="absolute inset-0 overflow-y-auto bg-card pe-[var(--calendar-room,0px)]">
      {!hasEvents ? (
        <div className="flex min-h-[70svh] flex-col items-center justify-center py-16 text-center">
          <span className="text-muted-foreground/50 mb-2">
            <CalendarIcon size={32} />
          </span>
          <h3 className="text-lg font-semibold">No events scheduled</h3>
          <p className="text-muted-foreground">
            Events in this {AgendaDaysToShow}-day range show up here, grouped
            by day.
          </p>
          {onEventCreate && (
            <Button
              variant="outline"
              className="mt-4"
              onClick={() =>
                onEventCreate(
                  wallClockToUtc(
                    firstDay,
                    DefaultStartHour,
                    0,
                    resolvedTimezone,
                  ),
                )
              }
            >
              <Plus aria-hidden="true" />
              Create event
            </Button>
          )}
        </div>
      ) : (
        <div className="mx-auto w-full max-w-[760px] space-y-5 px-3 pt-1 pb-8 sm:px-6">
          {days.map((day) => {
            const dayEvents = getAgendaEventsForDay(
              events,
              day,
              resolvedTimezone,
            );

            if (dayEvents.length === 0) return null;

            const today = isTodayInTimezone(day, resolvedTimezone);

            return (
              <section key={day.toString()} className="flex flex-col gap-1.5">
                <header
                  className="sticky top-0 z-10 flex items-baseline gap-2 bg-card px-3.5 pt-3 pb-2"
                  data-today={today || undefined}
                >
                  <h3 className={cn("text-[15px] font-semibold", today && "text-accent")}>
                    {today ? "Today" : format(day, "EEEE")}
                  </h3>
                  <span className="text-[15px] text-muted-foreground tabular-nums">
                    {format(day, "d MMMM")}
                  </span>
                </header>
                <div className="flex flex-col">
                  {dayEvents.map((event) => (
                    <EventItem
                      key={event.id}
                      event={event}
                      view="agenda"
                      onClick={(e) => handleEventClick(event, e)}
                      timeFormat={timeFormat}
                      timezone={timezone}
                      onEdit={onEventEdit}
                      onDelete={onEventDelete}
                      onView={onEventView}
                    />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
