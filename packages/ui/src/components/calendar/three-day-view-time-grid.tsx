"use client";

import {
  formatCalendarDayKey,
  isTodayInTimezone,
  wallClockToUtc,
  type TimeFormat,
} from "@workspace/calendar-core";

import type { RefObject } from "react";
import { cn } from "../../lib/utils";
import { CurrentTimeIndicator } from "./current-time-indicator";
import { DraggableEvent } from "./draggable-event";
import { DroppableCell } from "./droppable-cell";
import { EventResizeHandles } from "./event-resize-handle";
import { TimeGridSelection } from "./time-grid-selection";
import { useTimeGridPointerRange } from "./use-time-grid-pointer-range";
import type { PositionedTimelineEvent } from "./timeline-layout";
import type { CalendarEvent } from "./types";
import { WEEK_HOUR_VALUES, formatWeekHourLabel } from "./week-view-hours";

export function ThreeDayViewTimeGrid({
  currentTimePosition,
  currentTimeVisible,
  days,
  onEventClick,
  onEventCreate,
  onEventDelete,
  onEventEdit,
  onEventView,
  processedDayEvents,
  scrollRef,
  timeFormat,
  timezone,
}: {
  currentTimePosition: number;
  currentTimeVisible: boolean;
  days: Date[];
  onEventClick: (
    event: CalendarEvent,
    mouseEvent: React.MouseEvent,
    dayIndex: number,
  ) => void;
  onEventCreate: (
    startTime: Date,
    endTime?: Date,
    anchor?: { x: number; y: number },
  ) => void;
  onEventDelete?: (event: CalendarEvent) => void;
  onEventEdit?: (event: CalendarEvent) => void;
  onEventView?: (event: CalendarEvent) => void;
  processedDayEvents: PositionedTimelineEvent[][];
  scrollRef: RefObject<HTMLDivElement | null>;
  timeFormat: TimeFormat;
  timezone: string;
}) {
  const pointer = useTimeGridPointerRange({ timezone, onCreate: onEventCreate });

  return (
    <div
      ref={scrollRef}
      // Focusable so keyboard users can scroll empty days (WCAG 2.1.1).
      role="region"
      aria-label={`${days.length}-day schedule`}
      tabIndex={0}
      className="grid min-h-0 flex-1 overflow-y-auto pe-[var(--calendar-room,0px)] outline-none [scrollbar-gutter:stable] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      style={{
        gridTemplateColumns: `var(--calendar-hours-width) repeat(${days.length}, minmax(0, 1fr))`,
        scrollBehavior: "smooth",
      }}
    >
      <div>
        {WEEK_HOUR_VALUES.map((hourValue) => (
          <div
            key={hourValue}
            className="relative min-h-[var(--week-cells-height)]"
          >
            <span
              className={cn(
                "absolute -top-3 left-0 flex h-6 w-full items-center justify-end pe-2 text-[11px] text-muted-foreground tabular-nums sm:pe-3 sm:text-[13px]",
                hourValue === 0 && "hidden",
              )}
            >
              {formatWeekHourLabel(hourValue, timeFormat)}
            </span>
          </div>
        ))}
      </div>

      {days.map((day, dayIndex) => (
        <div
          key={formatCalendarDayKey(day)}
          {...pointer.columnProps(day)}
          className="relative min-w-0 border-l border-border/80 select-none"
        >
          {(processedDayEvents[dayIndex] ?? []).map((positionedEvent) => (
            // repo-rules-allow wcag-keyboard-access: positioning wrapper that only stops click propagation; the inner DraggableEvent button is the keyboard target
            <div
              key={
                positionedEvent.event?.id ??
                `${formatCalendarDayKey(day)}-${positionedEvent.top}-${positionedEvent.left}-${positionedEvent.zIndex}`
              }
              className="absolute z-10 h-full"
              style={{
                top: `${positionedEvent.top}px`,
                height: `${positionedEvent.height}px`,
                left: `${positionedEvent.left * 100}%`,
                width: `${positionedEvent.width * 100}%`,
                zIndex: positionedEvent.zIndex,
              }}
              onClick={(mouseEvent) => mouseEvent.stopPropagation()}
            >
              <div className={cn(
                  "h-full w-full overflow-hidden pb-[3px] sm:pr-[5px] sm:pl-1",
                  days.length > 3 ? "px-px" : "px-[3px]",
                )}>
                {positionedEvent.event && (
                  <DraggableEvent
                    event={positionedEvent.event}
                    view="week"
                    onClick={(mouseEvent) =>
                      onEventClick(positionedEvent.event, mouseEvent, dayIndex)
                    }
                    showTime
                    height={positionedEvent.height}
                    timeFormat={timeFormat}
                    timezone={timezone}
                    onEdit={onEventEdit}
                    onDelete={onEventDelete}
                    onView={onEventView}
                  />
                )}
              </div>
              <EventResizeHandles
                event={positionedEvent.event}
                onResizeStart={(pointerEvent, edge) =>
                  pointer.startResize(pointerEvent, positionedEvent.event, edge, day)
                }
              />
            </div>
          ))}
          {pointer.selection?.dayKey === formatCalendarDayKey(day) ? (
            <TimeGridSelection
              startQuarter={pointer.selection.startQuarter}
              endQuarter={pointer.selection.endQuarter}
            />
          ) : null}

          {currentTimeVisible && isTodayInTimezone(day, timezone) && (
            <CurrentTimeIndicator position={currentTimePosition} />
          )}

          {WEEK_HOUR_VALUES.map((hourValue) => (
            <div
              key={hourValue}
              className="relative min-h-[var(--week-cells-height)] border-b border-border/60 last:border-b-0"
            >
              {[0, 1, 2, 3].map((quarter) => (
                <DroppableCell
                  key={`${hourValue}-${quarter}`}
                  id={`3day-cell-${formatCalendarDayKey(day)}-${hourValue}-${quarter}`}
                  date={day}
                  time={hourValue + quarter * 0.25}
                  className={cn(
                    "absolute w-full",
                    quarter === 0 && "top-0",
                    quarter === 1 && "top-1/4",
                    quarter === 2 && "top-1/2",
                    quarter === 3 && "top-3/4",
                  )}
                  style={{ height: "calc(var(--week-cells-height) / 4)" }}
                  onClick={() => {
                    onEventCreate(
                      wallClockToUtc(day, hourValue, quarter * 15, timezone),
                    );
                  }}
                />
              ))}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
