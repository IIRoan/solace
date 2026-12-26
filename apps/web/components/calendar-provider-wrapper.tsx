"use client";

import { ReactNode } from "react";
import { CalendarProvider, type CalendarView } from "@workspace/ui/components/calendar";
import { useSharedCalendarData } from "@/components/calendar-data-provider";
import { useSetCalendarVisibility } from "@/hooks/use-set-calendar-visibility";
import { useSettings } from "@/hooks/use-settings";

interface CalendarProviderWrapperProps {
  children: ReactNode;
}

export function CalendarProviderWrapper({
  children,
}: CalendarProviderWrapperProps) {
  const calendarData = useSharedCalendarData();
  const { settings } = useSettings();
  const setCalendarVisibility = useSetCalendarVisibility();
  const defaultView = (settings?.defaultView ?? "month") as CalendarView;

  return (
    <CalendarProvider
      defaultView={defaultView}
      initialCalendars={calendarData.calendars}
      onCalendarVisibilityChange={setCalendarVisibility}
      onCurrentDateChange={calendarData.setMonth}
    >
      {children}
    </CalendarProvider>
  );
}
