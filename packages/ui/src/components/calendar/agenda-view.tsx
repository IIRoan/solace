"use client";

import { useMemo } from "react";
import { Calendar as CalendarIcon, Plus } from "lucide-react";
import { format } from "date-fns";
import {
  buildAgendaSections,
  isTodayInTimezone,
  resolveTimezone,
  utcToPickerDate,
  wallClockToUtc,
  type TimeFormat,
} from "@workspace/calendar-core";

import { Button } from "@workspace/ui/components/ui/button";
import { AgendaDaysToShow, DefaultStartHour } from "./constants";
import { CalendarEvent } from "./types";
import { EventItem } from "./event-item";
import { cn } from "@workspace/ui/lib/utils";

interface AgendaViewProps {
  currentDate: Date;
  events: CalendarEvent[];
  onEventSelect: (event: CalendarEvent) => void;
  onEventCreate?: (startTime: Date) => void;
  timeFormat: TimeFormat;
  timezone?: string;
}

export function AgendaView({
  currentDate,
  events,
  onEventSelect,
  onEventCreate,
  timeFormat,
  timezone,
}: AgendaViewProps) {
  const resolvedTimezone = resolveTimezone(timezone);
  const firstDay = useMemo(
    () => utcToPickerDate(currentDate, resolvedTimezone),
    [currentDate, resolvedTimezone],
  );
  const sections = useMemo(
    () => buildAgendaSections(events, firstDay, resolvedTimezone),
    [events, firstDay, resolvedTimezone],
  );

  const handleEventClick = (event: CalendarEvent, e: React.MouseEvent) => {
    e.stopPropagation();
    onEventSelect(event);
  };

  return (
    <div className="absolute inset-0 overflow-y-auto bg-card pe-[var(--calendar-room,0px)]">
      {sections.length === 0 ? (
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
          {sections.map(({ key, date: day, data }) => {
            const today = isTodayInTimezone(day, resolvedTimezone);

            return (
              <section key={key} className="flex flex-col gap-1.5">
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
                <div className="flex flex-col gap-1">
                  {data.map((event) => (
                    <EventItem
                      key={event.id}
                      event={event}
                      view="agenda"
                      agendaDay={day}
                      onClick={(e) => handleEventClick(event, e)}
                      timeFormat={timeFormat}
                      timezone={timezone}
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
