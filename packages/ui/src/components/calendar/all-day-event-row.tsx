"use client";

import { useMemo } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { isCancelledCalendarEvent, type TimeFormat } from "@workspace/calendar-core";

import { cn } from "@workspace/ui/lib/utils";
import { layoutAllDayRowEvents } from "./all-day-layout";
import { EventItem } from "./event-item";
import { formatChipTime, formatMultiDayLabel } from "./event-time-label";
import { isMultiDayEvent } from "./utils";
import type { CalendarEvent } from "./types";
import type { WeekEventHandlers } from "./week-view-types";

export function AllDayEventRow({
  columnTemplate,
  days,
  events,
  handlers,
  timezone,
  timeFormat,
}: {
  columnTemplate: string;
  days: Date[];
  events: CalendarEvent[];
  handlers: WeekEventHandlers;
  timezone: string;
  timeFormat: TimeFormat;
}) {
  const { placements, laneCount } = useMemo(
    () => layoutAllDayRowEvents(events, days, timezone),
    [days, events, timezone],
  );
  const rows = Math.max(laneCount, 1);

  return (
    <div
      className="relative z-30 grid w-full shrink-0 items-stretch overflow-hidden border-b border-border/80 pb-1 pe-[var(--calendar-room,0px)] [scrollbar-gutter:stable]"
      style={{
        gridTemplateColumns: columnTemplate,
        gridTemplateRows: `repeat(${rows}, minmax(1.625rem, auto))`,
      }}
    >
      <div
        className="flex min-h-[26px] items-center justify-end pe-1.5 text-[10.5px] leading-none whitespace-nowrap text-muted-foreground sm:pe-3 sm:text-[13px]"
        style={{ gridColumn: 1, gridRow: `1 / span ${rows}` }}
      >
        All day
      </div>

      {placements.map((placement) => {
        const { event } = placement;

        return (
          <div
            key={event.id}
            className="relative z-10 py-px pr-[5px] pl-1"
            style={{
              gridColumn: `${placement.startIndex + 2} / span ${placement.span}`,
              gridRow: placement.lane + 1,
            }}
          >
            <EventItem
              onClick={(mouseEvent) => handlers.onEventClick(event, mouseEvent)}
              event={event}
              view="month"
              isFirstDay={!placement.continuesBefore}
              isLastDay={!placement.continuesAfter}
              connectAcrossCells={false}
              className="mt-0 h-6 items-center text-[11px] sm:text-[12.5px]"
              timezone={timezone}
              timeFormat={timeFormat}
            >
              <div className="flex w-full min-w-0 items-center gap-0.5">
                {placement.continuesBefore ? (
                  <ChevronLeft
                    aria-hidden
                    className="size-2.5 shrink-0 opacity-70"
                    strokeWidth={2.25}
                  />
                ) : null}
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate font-semibold leading-tight",
                    isCancelledCalendarEvent(event) && "line-through",
                  )}
                >
                  {event.title}
                </span>
                {event.allDay ? null : (
                  <span className="hidden shrink-0 text-[11px] leading-none font-normal tabular-nums @min-[80px]/chip:inline @min-[400px]/chip:hidden">
                    {formatChipTime(new Date(event.start), timeFormat, timezone)}
                  </span>
                )}
                {isMultiDayEvent(event, timezone) ? (
                  <span className={cn(
                    "hidden shrink-0 text-[11px] leading-none font-normal tabular-nums",
                    event.allDay ? "@min-[260px]/chip:inline" : "@min-[400px]/chip:inline",
                  )}>
                    {formatMultiDayLabel(event, timeFormat, timezone)}
                  </span>
                ) : null}
                {placement.continuesAfter ? (
                  <ChevronRight
                    aria-hidden
                    className="size-2.5 shrink-0 opacity-70"
                    strokeWidth={2.25}
                  />
                ) : null}
              </div>
            </EventItem>
          </div>
        );
      })}
    </div>
  );
}
