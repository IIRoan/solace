"use client";

import { ReactNode } from "react";
import { useSetCalendarVisibility } from "@workspace/calendar-client/use-set-calendar-visibility";
import { CalendarProvider, type CalendarView } from "@workspace/ui/components/calendar";
import { toast } from "@workspace/ui/lib/toast";
import { useSharedCalendarData } from "@/components/calendar-data-provider";
import { useSettings } from "@/hooks/use-settings";
import { calendarApiService } from "@/lib/calendar-api-service";

interface CalendarProviderWrapperProps {
  children: ReactNode;
}

export function CalendarProviderWrapper({
  children,
}: CalendarProviderWrapperProps) {
  const calendarData = useSharedCalendarData();
  const { settings } = useSettings();
  const { setVisible } = useSetCalendarVisibility(calendarApiService, (message) => toast.error(message));
  const defaultView = (settings?.defaultView ?? "month") as CalendarView;

  return (
    <CalendarProvider
      defaultView={defaultView}
      initialCalendars={calendarData.calendars}
      onCalendarVisibilityChange={setVisible}
      onCurrentDateChange={calendarData.setMonth}
    >
      {children}
    </CalendarProvider>
  );
}
