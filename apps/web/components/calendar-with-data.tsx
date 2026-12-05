"use client";

import React, { useEffect, useState } from "react";
import {
  EventCalendar,
  SelectedEventProvider,
  useCalendarContext,
} from "@workspace/ui/components/calendar";
import { useSharedCalendarData } from "@/components/calendar-data-provider";
import { useCalendarPresentation } from "@/hooks/use-calendar-presentation";
import { useSettings } from "@/hooks/use-settings";
import { useUserTimeFormat } from "@/hooks/use-user-time-format";
import { useRecurringMovePrompt } from "@/hooks/use-recurring-move-prompt";
import { useDashboardUserActions } from "@/hooks/use-dashboard-user-actions";
import { useEventDeletePrompt } from "@/hooks/use-event-delete-prompt";
import { CalendarEventPanel } from "./calendar-event-panel";
import { useCommandPalette } from "./command-palette-context";
import { RecurringScopeModal } from "./command-palette/recurring-scope-modal";
import { EventConfirmDialog } from "./event-editor/event-confirm-dialog";
import { useCalendarWorkspaceReady } from "@/components/calendar-workspace-ready";
import { CalendarSearchCard } from "./calendar-search";
import {
  FORCE_LOADING_DESIGN_PREVIEW,
  PageLoadingOverlay,
} from "@workspace/ui/components/ui";

/** The calendar sheet with the opened event beside it. */
export function CalendarWithData() {
  const { isCalendarVisible, currentDate, currentView } = useCalendarContext();
  const { settings, loading: settingsLoading } = useSettings();
  const timeFormat = useUserTimeFormat();
  const { openEventEditor, panelEvent, previewEvent } = useCommandPalette();
  const [searchOpen, setSearchOpen] = useState(false);
  const calendarData = useSharedCalendarData();
  const { openNewEventEditor } = useDashboardUserActions({
    defaultCalendarId: settings?.defaultCalendarId,
    fallbackCalendarId: calendarData.calendars?.[0]?.id,
    defaultEventDuration: settings?.defaultEventDuration,
    openEventEditor,
  });
  const workspace = useCalendarWorkspaceReady();
  const { moveRecurringEvent, scopePrompt } = useRecurringMovePrompt(
    calendarData.editRecurringEvent,
  );
  const {
    requestDelete,
    confirmPrompt: deleteConfirmPrompt,
    scopePrompt: deleteScopePrompt,
  } = useEventDeletePrompt(calendarData);
  const {
    defaultCalendarId,
    handleSetPreview,
    initialView,
    isAllInitialLoading,
    overlayContext,
    transformedEvents,
    workingDays,
  } = useCalendarPresentation({
    calendarData,
    settings,
    settingsLoading,
    isCalendarVisible,
    currentDate,
    currentView,
    previewEvent,
  });

  useEffect(() => {
    if (FORCE_LOADING_DESIGN_PREVIEW || isAllInitialLoading) {
      return;
    }
    workspace?.markReady();
  }, [isAllInitialLoading, workspace]);

  // Stays mounted under the workspace overlay so the view paints in parallel; the shell hides chrome until markReady().
  return (
    <div className="@container/calendar relative flex min-h-0 min-w-0 flex-1 gap-3 overflow-x-clip">
      <SelectedEventProvider value={panelEvent?.id ?? null}>
        <EventCalendar
          className="isolate h-full min-w-0 flex-1"
          initialView={initialView}
          events={transformedEvents}
          categories={calendarData.categories}
          loading={settingsLoading}
          eventsLoading={calendarData.eventsLoading}
          error={calendarData.error}
          onCreateEvent={calendarData.createEvent}
          onUpdateEvent={calendarData.updateEvent}
          onMoveRecurringEvent={moveRecurringEvent}
          onEventDeleteRequest={requestDelete}
          onCreateCategory={calendarData.createCategory}
          onDateRangeChange={calendarData.setDateRange}
          showWeekNumbers={settings?.showWeekNumbers}
          compactView={settings?.compactView}
          timeFormat={timeFormat}
          defaultEventDuration={settings?.defaultEventDuration}
          defaultCalendarId={defaultCalendarId}
          weekStartDay={settings?.weekStartDay}
          workingDays={workingDays}
          timezone={settings?.timezone}
          onLoadNotifications={calendarData.loadNotifications}
          onUpdateNotifications={calendarData.updateNotifications}
          onEventEdit={openEventEditor}
          onSetPreview={handleSetPreview}
          onPrefetchRange={calendarData.prefetchRange}
          keyboardShortcuts={settings?.keyboardShortcuts !== false}
          onCreateShortcut={openNewEventEditor}
          search={{
            open: searchOpen,
            onOpenChange: setSearchOpen,
            content: <CalendarSearchCard onClose={() => setSearchOpen(false)} />,
          }}
        />
      </SelectedEventProvider>
      <CalendarEventPanel events={transformedEvents} />
      <RecurringScopeModal action="edit" {...scopePrompt} />
      <EventConfirmDialog {...deleteConfirmPrompt} />
      <RecurringScopeModal {...deleteScopePrompt} />
      {FORCE_LOADING_DESIGN_PREVIEW ? (
        <PageLoadingOverlay
          isLoading={true}
          messageContext={overlayContext}
          enableCycling={true}
        />
      ) : null}
    </div>
  );
}
