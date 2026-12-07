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
import { StartHour } from "./constants";
import { TimeGridSelection } from "./time-grid-selection";
import { useTimeGridPointerRange } from "./use-time-grid-pointer-range";
import type { PositionedTimelineEvent } from "./timeline-layout";
import { WEEK_HOUR_VALUES, formatWeekHourLabel } from "./week-view-hours";
import type { WeekEventHandlers } from "./week-view-types";

export function WeekViewTimeGrid({
  currentTimePosition,
  currentTimeVisible,
  days,
  handlers,
  processedDayEvents,
  scrollRef,
  timeFormat,
  timezone,
}: {
  currentTimePosition: number;
  currentTimeVisible: boolean;
  days: Date[];
  handlers: WeekEventHandlers;
  processedDayEvents: PositionedTimelineEvent[][];
  scrollRef: RefObject<HTMLDivElement | null>;
  timeFormat: TimeFormat;
  timezone: string;
}) {
  const pointer = useTimeGridPointerRange({
    timezone,
    onCreate: handlers.onEventCreate,
  });

  return (
    <div
      ref={scrollRef}
      // Focusable so keyboard users can scroll an empty week (WCAG 2.1.1).
      role="region"
      aria-label="Week schedule"
      tabIndex={0}
      className="grid flex-1 grid-cols-[var(--calendar-hours-width)_repeat(7,minmax(0,1fr))] overflow-y-auto pe-[var(--calendar-room,0px)] [scrollbar-gutter:stable] min-h-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      style={{ scrollBehavior: "auto" }}
    >
      <div className="grid auto-cols-fr">
        {WEEK_HOUR_VALUES.map((hourValue) => (
          <div
            key={hourValue}
            className="relative min-h-[var(--week-cells-height)]"
          >
            {hourValue > StartHour && (
              <span className="absolute -top-3 left-0 flex h-6 w-full items-center justify-end pe-2 text-[11px] text-muted-foreground tabular-nums sm:pe-3 sm:text-[13px]">
                {formatWeekHourLabel(hourValue, timeFormat)}
              </span>
            )}
          </div>
        ))}
      </div>

      {days.map((day, dayIndex) => (
        <div
          key={formatCalendarDayKey(day)}
          {...pointer.columnProps(day)}
          className="relative grid auto-cols-fr border-l border-border/80 select-none"
          data-today={isTodayInTimezone(day, timezone) || undefined}
        >
          {(processedDayEvents[dayIndex] ?? []).map((positionedEvent) => (
            // repo-rules-allow wcag-keyboard-access: positioning wrapper that only stops click propagation; the inner event button is the keyboard target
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
              <div className="h-full w-full pr-[5px] pb-[3px] pl-1">
                {positionedEvent.event && (
                  <DraggableEvent
                    event={positionedEvent.event}
                    view="week"
                    onClick={(mouseEvent) =>
                      handlers.onEventClick(positionedEvent.event, mouseEvent)
                    }
                    showTime
                    height={positionedEvent.height}
                    timeFormat={timeFormat}
                    timezone={timezone}
                    onEdit={handlers.onEventEdit}
                    onDelete={handlers.onEventDelete}
                    onView={handlers.onEventView}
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
                  id={`week-cell-d${formatCalendarDayKey(day)}-h${hourValue}-q${quarter}`}
                  date={day}
                  time={hourValue + quarter * 0.25}
                  className={cn(
                    "absolute h-[calc(var(--week-cells-height)/4)] w-full",
                    quarter === 0 && "top-0",
                    quarter === 1 && "top-[calc(var(--week-cells-height)/4)]",
                    quarter === 2 &&
                      "top-[calc(var(--week-cells-height)/4*2)]",
                    quarter === 3 &&
                      "top-[calc(var(--week-cells-height)/4*3)]",
                  )}
                  onClick={() => {
                    handlers.onEventCreate(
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
