"use client";

import React, {
  createContext,
  use,
  useState,
  useMemo,
  useRef,
  useCallback,
  useSyncExternalStore,
  ReactNode,
} from "react";
import { createLogger } from "@workspace/logger";
import {
  Calendar,
  CalendarView,
} from "./types";
import {
  getStoredCalendarViewServerSnapshot,
  getStoredCalendarViewSnapshot,
  subscribeStoredCalendarView,
  writeStoredCalendarView,
} from "./calendar-view-storage";

const log = createLogger("calendar-context");
const EMPTY_CALENDARS: Calendar[] = [];
const PRERENDER_CALENDAR_DATE = new Date(0);
const subscribeNever = () => () => {};

interface CalendarContextType {
  currentDate: Date;
  setCurrentDate: (date: Date) => void;

  currentView: CalendarView;
  setCurrentView: (view: CalendarView) => void;

  calendars: Calendar[];
  toggleCalendarVisibility: (calendarId: string) => void;
  isCalendarVisible: (calendarId: string) => boolean;
  getVisibleCalendars: () => Calendar[];
}

const CalendarContext = createContext<CalendarContextType | undefined>(
  undefined,
);

export function useCalendarContext() {
  const context = use(CalendarContext);
  if (context === undefined) {
    throw new Error(
      "useCalendarContext must be used within a CalendarProvider",
    );
  }
  return context;
}

interface CalendarProviderProps {
  children: ReactNode;
  defaultView?: CalendarView;
  initialCalendars?: Calendar[];
  onCalendarVisibilityChange?: (calendarId: string, isVisible: boolean) => void;
  /** Told about every date the calendar moves to, so a data layer above the provider can follow without an effect. */
  onCurrentDateChange?: (date: Date) => void;
}

function getBootstrapCalendarDate(): Date {
  if (typeof document !== "undefined") {
    const raw = document.documentElement.dataset.calendarBootstrapDate;
    if (raw) {
      const parsed = new Date(raw);
      if (!Number.isNaN(parsed.getTime())) {
        return parsed;
      }
    }
  }

  if (typeof window !== "undefined") {
    const rawDate = new URLSearchParams(window.location.search).get("date");
    const match = rawDate?.match(/^(\d{4})-(\d{2})-(\d{2})$/);

    if (match) {
      const parsed = new Date(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3]),
        12,
        0,
        0,
        0,
      );

      if (!Number.isNaN(parsed.getTime())) {
        return parsed;
      }
    }
  }

  return new Date();
}

function getServerBootstrapCalendarDate(): Date {
  return PRERENDER_CALENDAR_DATE;
}

export function useBootstrapCalendarDate(): Date {
  const clientDateRef = useRef<Date | null>(null);
  const getClientSnapshot = useCallback(() => {
    clientDateRef.current ??= getBootstrapCalendarDate();
    return clientDateRef.current;
  }, []);

  return useSyncExternalStore(
    subscribeNever,
    getClientSnapshot,
    getServerBootstrapCalendarDate,
  );
}

function validateCalendarDate(date: Date | string | null | undefined): Date {
  if (!date) {
    return new Date();
  }

  const dateObj = typeof date === "string" ? new Date(date) : date;

  if (isNaN(dateObj.getTime())) {
    log.warn("Invalid date provided, falling back to current date:", date);
    return new Date();
  }

  const now = new Date();
  const minDate = new Date(now.getFullYear() - 10, 0, 1);
  const maxDate = new Date(now.getFullYear() + 10, 11, 31);

  if (dateObj < minDate || dateObj > maxDate) {
    log.warn(
      "Date out of reasonable bounds, falling back to current date:",
      date,
    );
    return new Date();
  }

  const daysDiff =
    Math.abs(dateObj.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);
  if (daysDiff > 365 * 5) {
    log.warn("Date seems too far from current date, falling back:", date);
    return new Date();
  }

  return dateObj;
}

export function useStoredCalendarView(defaultView: CalendarView) {
  const getViewSnapshot = useCallback(
    () => getStoredCalendarViewSnapshot(defaultView),
    [defaultView],
  );
  const getViewServerSnapshot = useCallback(
    () => getStoredCalendarViewServerSnapshot(defaultView),
    [defaultView],
  );
  const currentView = useSyncExternalStore(
    subscribeStoredCalendarView,
    getViewSnapshot,
    getViewServerSnapshot,
  );
  const setCurrentView = useCallback((view: CalendarView) => {
    writeStoredCalendarView(view);
  }, []);

  return { currentView, setCurrentView };
}

export function CalendarProvider({
  children,
  defaultView = "month",
  initialCalendars = EMPTY_CALENDARS,
  onCalendarVisibilityChange,
  onCurrentDateChange,
}: CalendarProviderProps) {
  const bootstrappedDate = useBootstrapCalendarDate();
  const [overrideDate, setOverrideDate] = useState<Date | null>(null);
  const currentDate = overrideDate ?? bootstrappedDate;

  const { currentView, setCurrentView } = useStoredCalendarView(defaultView);
  const calendars = initialCalendars;

  const isCalendarVisible = useCallback(
    (calendarId: string) =>
      calendars.find((calendar) => calendar.id === calendarId)?.isVisible ?? true,
    [calendars],
  );

  const toggleCalendarVisibility = useCallback(
    (calendarId: string) =>
      onCalendarVisibilityChange?.(calendarId, !isCalendarVisible(calendarId)),
    [isCalendarVisible, onCalendarVisibilityChange],
  );

  const getVisibleCalendars = useCallback(
    () => calendars.filter((calendar) => calendar.isVisible ?? true),
    [calendars],
  );

  const setCurrentDateWithPersistence = useCallback(
    (date: Date) => {
      const nextDate = validateCalendarDate(date);
      setOverrideDate(nextDate);
      onCurrentDateChange?.(nextDate);
    },
    [onCurrentDateChange],
  );

  const value = useMemo(
    () => ({
      currentDate,
      setCurrentDate: setCurrentDateWithPersistence,
      currentView,
      setCurrentView,
      calendars,
      toggleCalendarVisibility,
      isCalendarVisible,
      getVisibleCalendars,
    }),
    [
      calendars,
      currentDate,
      currentView,
      getVisibleCalendars,
      isCalendarVisible,
      setCurrentDateWithPersistence,
      setCurrentView,
      toggleCalendarVisibility,
    ],
  );

  return (
    <CalendarContext.Provider value={value}>
      {children}
    </CalendarContext.Provider>
  );
}
