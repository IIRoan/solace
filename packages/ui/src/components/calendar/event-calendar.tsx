"use client";

import { useDeferredValue, useLayoutEffect, useRef, useState } from "react";
import { createLogger } from "@workspace/logger";
import {
  getCalendarViewAnimationKey,
  getPrefetchCalendarDateRange,
  navigateCalendarInstant,
  resolveTimezone,
  type TimeFormat,
} from "@workspace/calendar-core";
import { RefreshCw } from "lucide-react";
import { toast } from "../../lib/toast";

import { useCalendarContext } from "./calendar-context";
import { CalendarDndProvider } from "./calendar-dnd-context";
import { CalendarShortcutsDialog } from "./calendar-shortcuts-dialog";
import { EventCalendarContextMenu } from "./event-calendar-context-menu";
import {
  persistDraggedCalendarEvent,
  type DraggedEventVerb,
  type MoveRecurringCalendarEvent,
} from "./event-calendar-mutations";
import { EventCalendarToolbar, type CalendarToolbarSearch } from "./event-calendar-toolbar";
import { EventCalendarViewStage } from "./event-calendar-views";
import { CalendarSkeleton } from "./calendar-skeleton";
import { GoToDateDialog } from "./go-to-date-dialog";
import {
  EventGap,
  EventHeight,
  WeekCellsHeight,
} from "./constants";
import { useCalendarShortcuts } from "./use-calendar-view-shortcuts";
import { useEventCalendarContextMenu } from "./use-event-calendar-context-menu";
import { addMinutesToDate } from "./utils";
import type { CalendarEvent, CalendarView } from "./types";
import type { EventNotification } from "./notification-manager";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { ErrorBoundary } from "../ui/error-boundary";
import { usePrefersReducedMotion } from "../../hooks/use-prefers-reduced-motion";
import { slideFadeIn } from "../../lib/motion";

const log = createLogger("event-calendar");

const EMPTY_CALENDAR_EVENTS: CalendarEvent[] = [];
const DEFAULT_WORKING_DAYS = [1, 2, 3, 4, 5];

function reloadWindow() {
  window.location.reload();
}

export interface EventCalendarProps {
  className?: string;
  initialView?: CalendarView;
  events?: CalendarEvent[];
  categories?: unknown[];
  loading?: boolean;
  eventsLoading?: boolean;
  error?: { message?: string } | null;
  onCreateEvent?: (event: unknown) => Promise<unknown>;
  onUpdateEvent?: (id: string, event: unknown) => Promise<unknown>;
  onMoveRecurringEvent?: MoveRecurringCalendarEvent;
  /** Asks the app to confirm and delete an event; the calendar never deletes without that prompt. */
  onEventDeleteRequest?: (event: CalendarEvent) => void;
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
  themeSettings?: {
    currentTheme: "light" | "dark" | "system";
    updateTheme: (theme: "light" | "dark" | "system") => Promise<void>;
  };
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
      eventViewMode?: "view" | "edit" | "duplicate";
    },
  ) => void;
  onSetPreview?: (event: CalendarEvent | null) => void;
  onPrefetchRange?: (range: { start: Date; end: Date }) => void;
  /** Single-key shortcuts; the account's sealed preference, on unless turned off. */
  keyboardShortcuts?: boolean;
  onCreateShortcut?: () => void;
  search?: CalendarToolbarSearch;
}

export function EventCalendar({
  className,
  events = EMPTY_CALENDAR_EVENTS,
  loading = false,
  eventsLoading = false,
  error = null,
  onUpdateEvent,
  onMoveRecurringEvent,
  onEventDeleteRequest,
  showWeekNumbers = false,
  compactView = false,
  timeFormat,
  defaultEventDuration = 60,
  defaultCalendarId = null,
  weekStartDay = 1,
  workingDays = DEFAULT_WORKING_DAYS,
  timezone,
  onEventEdit,
  onSetPreview,
  onPrefetchRange,
  keyboardShortcuts = true,
  onCreateShortcut,
  search,
}: EventCalendarProps) {
  const { calendars, currentDate, setCurrentDate, currentView, setCurrentView } =
    useCalendarContext();
  const view = currentView;
  const resolvedTimezone = resolveTimezone(timezone);
  const deferredEvents = useDeferredValue(events);
  const navDirectionRef = useRef<1 | -1>(1);
  const viewStageRef = useRef<HTMLDivElement>(null);
  const shouldReduceMotion = usePrefersReducedMotion();
  const updateEvent = onUpdateEvent || (async () => {});
  const [goToDateOpen, setGoToDateOpen] = useState(false);
  const [shortcutsHelpOpen, setShortcutsHelpOpen] = useState(false);

  const {
    handleContextMenuCapture,
    lastClickPositionRef,
    menuOpen,
    menuPosition,
    menuTarget,
    setMenuOpen,
  } = useEventCalendarContextMenu({
    defaultCalendarId,
    defaultEventDuration,
    events,
    onSetPreview,
    timezone,
  });

  const navigateTo = (newDate: Date) => {
    setCurrentDate(newDate);
  };

  const handlePrevious = () => {
    navDirectionRef.current = -1;
    navigateTo(navigateCalendarInstant(currentDate, view, -1, resolvedTimezone));
  };

  const handleNext = () => {
    navDirectionRef.current = 1;
    navigateTo(navigateCalendarInstant(currentDate, view, 1, resolvedTimezone));
  };

  const prefetchAdjacentRange = (direction: "prev" | "next") => {
    onPrefetchRange?.(
      getPrefetchCalendarDateRange({
        currentDate,
        view,
        direction: direction === "next" ? 1 : -1,
        weekStartDay,
        timezone: resolvedTimezone,
      }),
    );
  };

  const handleToday = () => {
    navDirectionRef.current = currentDate < new Date() ? 1 : -1;
    navigateTo(new Date());
  };

  const handleGoToDate = (date: Date) => {
    navDirectionRef.current = currentDate < date ? 1 : -1;
    navigateTo(date);
  };

  useCalendarShortcuts(
    {
      onViewChange: setCurrentView,
      onPrevious: handlePrevious,
      onNext: handleNext,
      onToday: handleToday,
      onGoToDate: () => setGoToDateOpen(true),
      onCreate: onCreateShortcut,
      onSearch: search ? () => search.onOpenChange(true) : undefined,
      onHelp: () => setShortcutsHelpOpen(true),
    },
    keyboardShortcuts && !loading && !error,
  );

  const calendarViewKey = getCalendarViewAnimationKey(
    view,
    currentDate,
    weekStartDay,
    resolvedTimezone,
  );
  const canAnimateCalendar = !loading && !error;

  useLayoutEffect(() => {
    const node = viewStageRef.current;
    if (!canAnimateCalendar || shouldReduceMotion || !node) {
      return;
    }

    const animation = slideFadeIn(
      node,
      { x: navDirectionRef.current > 0 ? 32 : -32 },
      { duration: 280 },
    );
    return () => animation?.cancel();
  }, [calendarViewKey, canAnimateCalendar, shouldReduceMotion]);

  const handleEventSelect = (event: CalendarEvent) => {
    onEventEdit?.(event);
  };

  const handleEventCreate = (
    startTime: Date,
    endTime?: Date,
    anchor?: { x: number; y: number },
  ) => {
    startTime.setSeconds(0);
    startTime.setMilliseconds(0);

    const newEvent: CalendarEvent = {
      id: "",
      title: "",
      start: startTime,
      end: endTime ?? addMinutesToDate(startTime, defaultEventDuration),
      allDay: false,
      calendarId: defaultCalendarId || "",
      userId: "",
      createdAt: new Date(),
      updatedAt: new Date(),
      timezone: resolvedTimezone,
    };
    const anchorPos = anchor ?? lastClickPositionRef.current;
    if (anchorPos) {
      onEventEdit?.(newEvent, { mode: "popover", anchorPosition: anchorPos });
      return;
    }
    onEventEdit?.(newEvent);
  };

  const handleEventDelete = (eventId: string) => {
    const event = events.find((item) => item.id === eventId);
    if (event) onEventDeleteRequest?.(event);
  };

  const handleEventUpdate = (
    updatedEvent: CalendarEvent,
    verb?: DraggedEventVerb,
  ) =>
    persistDraggedCalendarEvent({
      timezone: resolvedTimezone,
      timeFormat,
      updateEvent,
      moveRecurringEvent: onMoveRecurringEvent,
      originalEvent: events.find((event) => event.id === updatedEvent.id),
      updatedEvent,
      verb,
    });

  if (loading) {
    return (
      <div className={cn("overflow-hidden rounded-sheet bg-card", className)}>
        <CalendarSkeleton view={view} compactView={compactView} />
      </div>
    );
  }

  if (error) {
    return (
      <div className={cn("flex items-center justify-center rounded-sheet bg-card", className)}>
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
        data-slot="calendar-sheet"
        className={cn(
          "relative flex h-full flex-col overflow-hidden rounded-sheet bg-card has-data-[slot=month-view]:flex-1",
          className,
        )}
        style={
          {
            "--event-height": `${compactView ? Math.round(EventHeight * 0.75) : EventHeight}px`,
            "--event-gap": `${compactView ? Math.round(EventGap * 0.5) : EventGap}px`,
            "--week-cells-height": `${compactView ? Math.round(WeekCellsHeight * 0.85) : WeekCellsHeight}px`,
            "--calendar-hours-width": "62px",
          } as React.CSSProperties
        }
        onContextMenuCapture={handleContextMenuCapture}
      >
        <CalendarDndProvider
          onEventUpdate={handleEventUpdate}
          timezone={timezone}
          timeFormat={timeFormat}
        >
          <EventCalendarToolbar
            currentDate={currentDate}
            eventsLoading={eventsLoading}
            loading={loading}
            onNext={handleNext}
            onPrefetchNext={() => prefetchAdjacentRange("next")}
            onPrefetchPrevious={() => prefetchAdjacentRange("prev")}
            onPrevious={handlePrevious}
            search={search}
            onToday={handleToday}
            onViewChange={setCurrentView}
            showShortcuts={keyboardShortcuts}
            timezone={resolvedTimezone}
            view={view}
            weekStartDay={weekStartDay}
          />
          <EventCalendarViewStage
            compactView={compactView}
            currentDate={currentDate}
            events={deferredEvents}
            onEventCreate={handleEventCreate}
            onEventDelete={handleEventDelete}
            onEventEdit={onEventEdit}
            onEventSelect={handleEventSelect}
            showWeekNumbers={showWeekNumbers}
            stageKey={calendarViewKey}
            stageRef={viewStageRef}
            timeFormat={timeFormat}
            timezone={timezone}
            view={view}
            weekStartDay={weekStartDay}
            workingDays={workingDays}
          />
        </CalendarDndProvider>
      </div>

      <EventCalendarContextMenu
        calendars={calendars}
        currentDate={currentDate}
        onCreateEvent={handleEventCreate}
        onDeleteEvent={handleEventDelete}
        onEditEvent={onEventEdit}
        onOpenChange={(open) => {
          setMenuOpen(open);
          if (!open) {
            onSetPreview?.(null);
          }
        }}
        open={menuOpen}
        position={menuPosition}
        target={menuTarget}
        timezone={resolvedTimezone}
      />
      <GoToDateDialog
        currentDate={currentDate}
        onGoToDate={handleGoToDate}
        onOpenChange={setGoToDateOpen}
        open={goToDateOpen}
        timezone={resolvedTimezone}
      />
      <CalendarShortcutsDialog
        onOpenChange={setShortcutsHelpOpen}
        open={shortcutsHelpOpen}
      />
    </ErrorBoundary>
  );
}
