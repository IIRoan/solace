"use client";

import { useMemo } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  formatEventSpanLabel,
  isCancelledCalendarEvent,
  type TimeFormat,
} from "@workspace/calendar-core";

import { cn } from "../../lib/utils";
import { layoutAllDayRowEvents } from "./all-day-layout";
import { EventItem } from "./event-item";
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
        const showDateRange = isMultiDayEvent(event, timezone);
        const spanLabel = showDateRange
          ? formatEventSpanLabel(event, timezone)
          : null;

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
              className="mt-0 h-6 min-h-[20px] items-center text-[11px] sm:min-h-[20px] sm:text-[12.5px]"
              timezone={timezone}
              timeFormat={timeFormat}
              onEdit={handlers.onEventEdit}
              onDelete={handlers.onEventDelete}
              onView={handlers.onEventView}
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
                {spanLabel ? (
                  <span
                    className={cn(
                      "text-[11px] font-normal tabular-nums leading-none",
                      placement.span > 1 ? "shrink-0" : "min-w-0 truncate",
                    )}
                  >
                    {spanLabel}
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
