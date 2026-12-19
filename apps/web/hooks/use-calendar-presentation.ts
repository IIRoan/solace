"use client";

import { useState } from "react";
import type {
  CalendarEvent as UiCalendarEvent,
} from "@workspace/ui/components/calendar";

import {
  createCalendarMap,
  createVisibleCalendarIdSet,
  mergePreviewCalendarEvents,
  normalizePreviewEventCalendarId,
  parseWorkingDays,
  resolveCalendarLoadingState,
  transformCalendarEvents,
  type UserSettings,
} from "@workspace/calendar-core";
import type { UseCalendarDataReturn } from "./use-calendar-data";

type CalendarPresentationData = Pick<
  UseCalendarDataReturn,
  | "calendars"
  | "events"
  | "categories"
  | "calendarsLoading"
  | "categoriesLoading"
  | "eventsLoading"
>;

type UseCalendarPresentationOptions = {
  calendarData: CalendarPresentationData;
  settings?: UserSettings | null;
  settingsLoading: boolean;
  isCalendarVisible: (calendarId: string) => boolean;
  previewEvent?: UiCalendarEvent | null;
};

export function useCalendarPresentation({
  calendarData,
  settings,
  settingsLoading,
  isCalendarVisible,
  previewEvent,
}: UseCalendarPresentationOptions) {
  const [contextPreviewEvent, setContextPreviewEvent] =
    useState<UiCalendarEvent | null>(null);
  const defaultCalendarId =
    settings?.defaultCalendarId || calendarData.calendars[0]?.id || "";

  const workingDays = parseWorkingDays(settings?.workingDays);

  const calendarMap = createCalendarMap(calendarData.calendars);

  const visibleCalendarIds = createVisibleCalendarIdSet(calendarData.calendars, isCalendarVisible);

  const baseTransformedEvents = transformCalendarEvents(
    calendarData.events,
    calendarMap,
    visibleCalendarIds,
  );

  const transformedEvents = mergePreviewCalendarEvents({
    baseEvents: baseTransformedEvents,
    calendarMap,
    previewEvents: [previewEvent, contextPreviewEvent],
  });

  const loadingState = resolveCalendarLoadingState({
    settingsLoading,
    calendarsLoading: calendarData.calendarsLoading,
    calendarCount: calendarData.calendars.length,
    categoriesLoading: calendarData.categoriesLoading,
    categoryCount: calendarData.categories.length,
    eventsLoading: calendarData.eventsLoading,
    eventCount: calendarData.events.length,
  });

  const handleSetPreview = (event: UiCalendarEvent | null) => {
    setContextPreviewEvent(
      normalizePreviewEventCalendarId(event, defaultCalendarId),
    );
  };

  return {
    defaultCalendarId,
    handleSetPreview,
    isAllInitialLoading: loadingState.isAllInitialLoading,
    overlayContext: loadingState.overlayContext,
    transformedEvents,
    workingDays,
  };
}
