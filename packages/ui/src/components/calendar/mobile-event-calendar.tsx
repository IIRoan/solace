"use client";

import { createLogger } from "@workspace/logger";
import { resolveTimezone, type TimeFormat } from "@workspace/calendar-core";
import { RefreshCw } from "lucide-react";
import { toast } from "../../lib/toast";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { ErrorBoundary } from "../ui/error-boundary";
import { useCalendarContext } from "./calendar-context";
import { CalendarDndProvider } from "./calendar-dnd-context";
import { CalendarSkeleton } from "./calendar-skeleton";
import {
  EventGap,
  EventHeight,
  WeekCellsHeight,
} from "./constants";
import {
  persistDraggedCalendarEvent,
  type MoveRecurringCalendarEvent,
} from "./event-calendar-mutations";
import { MobileEventCalendarViews } from "./mobile-event-calendar-views";
import { useCalendarShortcuts } from "./use-calendar-view-shortcuts";
import type { EventNotification } from "./notification-manager";
import type { CalendarEvent, CalendarView } from "./types";
import { addMinutesToDate } from "./utils";

const log = createLogger("mobile-calendar");

const EMPTY_CALENDAR_EVENTS: CalendarEvent[] = [];
const DEFAULT_WORKING_DAYS = [1, 2, 3, 4, 5];

function reloadWindow() {
  window.location.reload();
}

export interface MobileEventCalendarProps {
  className?: string;
  initialView?: CalendarView;
  currentDateOverride?: Date;
  events?: CalendarEvent[];
  categories?: unknown[];
  loading?: boolean;
  eventsLoading?: boolean;
  error?: { message?: string } | null;
  onCreateEvent?: (event: unknown) => Promise<unknown>;
  onUpdateEvent?: (id: string, event: unknown) => Promise<unknown>;
  onMoveRecurringEvent?: MoveRecurringCalendarEvent;
  onCreateCategory?: (category: unknown) => Promise<unknown>;
  onDateRangeChange?: (dateRange: { start: Date; end: Date }) => void;
  showWeekNumbers?: boolean;
  compactView?: boolean;
  timeFormat: TimeFormat;
  defaultEventDuration?: number;
  defaultCalendarId?: string | null;
  weekStartDay?: number;
  workingDays?: number[];
  timezone?: string;
  onLoadNotifications?: (eventId: string) => Promise<EventNotification[]>;
  onUpdateNotifications?: (
    eventId: string,
    notifications: EventNotification[],
  ) => Promise<void>;
  onEventEdit?: (
    event: CalendarEvent,
    options?: {
      mode?: "modal" | "popover";
      anchorPosition?: { x: number; y: number };
    },
  ) => void;
  onViewChange?: (view: CalendarView) => void;
  /** Single-key view shortcuts; the account's sealed preference, on unless turned off. */
  keyboardShortcuts?: boolean;
}

export function MobileEventCalendar({
  className,
  events = EMPTY_CALENDAR_EVENTS,
  loading = false,
  error = null,
  onUpdateEvent,
  onMoveRecurringEvent,
  showWeekNumbers = false,
  compactView = false,
  timeFormat,
  defaultEventDuration = 60,
  defaultCalendarId = null,
  weekStartDay = 1,
  workingDays = DEFAULT_WORKING_DAYS,
  timezone,
  onEventEdit,
  onViewChange,
  currentDateOverride,
  keyboardShortcuts = true,
}: MobileEventCalendarProps) {
  const { currentDate: contextCurrentDate, currentView, setCurrentView } =
    useCalendarContext();
  const currentDate = currentDateOverride || contextCurrentDate;
  const view = currentView;
  const resolvedTimezone = resolveTimezone(timezone);
  const updateEvent = onUpdateEvent || (async () => {});

  const setView = (nextView: CalendarView) => {
    setCurrentView(nextView);
    onViewChange?.(nextView);
  };

  useCalendarShortcuts({ onViewChange: setView }, keyboardShortcuts);

  const handleEventSelect = (event: CalendarEvent) => {
    onEventEdit?.(event);
  };

  const handleEventCreate = (startTime: Date, endTime?: Date) => {
    startTime.setSeconds(0);
    startTime.setMilliseconds(0);

    onEventEdit?.({
      id: "",
      title: "",
      start: startTime,
      end: endTime ?? addMinutesToDate(startTime, defaultEventDuration),
      allDay: false,
      calendarId: defaultCalendarId || "",
      userId: "",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  };

  if (loading) {
    return (
      <div className={cn("h-full", className)}>
        <CalendarSkeleton view={view} compactView={compactView} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-center">
          <p className="text-destructive mb-2">Failed to load calendar</p>
          <p className="text-sm text-muted-foreground">{error.message}</p>
          <Button variant="outline" className="mt-4" onClick={reloadWindow}>
            <RefreshCw className="size-4 mr-2" aria-hidden="true" />
            Retry
          </Button>
        </div>
      </div>
    );
  }

  return (
    <ErrorBoundary
      onError={(caughtError, errorInfo) => {
        log.error("Calendar error:", caughtError, errorInfo);
        toast.error("Calendar encountered an error. Refresh the page to try again.");
      }}
    >
      <div
        className="flex h-full min-h-0 flex-col"
        style={
          {
            "--event-height": `${compactView ? Math.round(EventHeight * 0.75) : EventHeight}px`,
            "--event-gap": `${compactView ? Math.round(EventGap * 0.5) : EventGap}px`,
            "--week-cells-height": `${compactView ? Math.round(WeekCellsHeight * 0.85) : WeekCellsHeight}px`,
            "--calendar-hours-width": view === "week" ? "46px" : "52px",
          } as React.CSSProperties
        }
      >
        <CalendarDndProvider
          onEventUpdate={(updatedEvent, verb) =>
            persistDraggedCalendarEvent({
              timezone: resolvedTimezone,
              timeFormat,
              updateEvent,
              moveRecurringEvent: onMoveRecurringEvent,
              originalEvent: events.find(
                (event) => event.id === updatedEvent.id,
              ),
              updatedEvent,
              verb,
            })
          }
          timezone={timezone}
          timeFormat={timeFormat}
        >
          <MobileEventCalendarViews
            compactView={compactView}
            currentDate={currentDate}
            events={events}
            onEventCreate={handleEventCreate}
            onEventSelect={handleEventSelect}
            showWeekNumbers={showWeekNumbers}
            timeFormat={timeFormat}
            timezone={timezone}
            view={view}
            weekStartDay={weekStartDay}
            workingDays={workingDays}
          />
        </CalendarDndProvider>
      </div>
    </ErrorBoundary>
  );
}
