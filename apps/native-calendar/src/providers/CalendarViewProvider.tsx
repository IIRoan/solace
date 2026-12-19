import React, {
  createContext,
  useContext,
  useMemo,
  useState,
} from "react";
import { useCachedDefaultView } from "../hooks/use-calendar-screen-queries";
import type { NativeCalendarView } from "../lib/calendar-views";

export type DetailCalendarView = NativeCalendarView;

interface CalendarViewContextValue {
  activeView: DetailCalendarView;
  currentDate: Date;
  selectedDate: Date;
  setActiveView: (view: DetailCalendarView) => void;
  setCurrentDate: (date: React.SetStateAction<Date>) => void;
  setSelectedDate: (date: React.SetStateAction<Date>) => void;
}

const CalendarViewContext = createContext<CalendarViewContextValue | null>(
  null,
);

export function CalendarViewProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const defaultView = useCachedDefaultView();
  const [seenDefault, setSeenDefault] = useState(defaultView);
  const [activeView, setActiveView] = useState<DetailCalendarView>(defaultView ?? "day");
  if (seenDefault !== defaultView) {
    setSeenDefault(defaultView);
    if (defaultView) setActiveView(defaultView);
  }
  const [currentDate, setCurrentDate] = useState<Date>(() => new Date());
  const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());

  const value = useMemo<CalendarViewContextValue>(
    () => ({
      activeView,
      currentDate,
      selectedDate,
      setActiveView,
      setCurrentDate,
      setSelectedDate,
    }),
    [
      activeView,
      currentDate,
      selectedDate,
      setActiveView,
      setCurrentDate,
      setSelectedDate,
    ],
  );

  return (
    <CalendarViewContext.Provider value={value}>
      {children}
    </CalendarViewContext.Provider>
  );
}

export function useCalendarView(): CalendarViewContextValue {
  const ctx = useContext(CalendarViewContext);
  if (!ctx) {
    throw new Error(
      "useCalendarView must be used within a CalendarViewProvider",
    );
  }
  return ctx;
}
