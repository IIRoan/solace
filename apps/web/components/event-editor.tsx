"use client";

import { useEffect, useEffectEvent, useImperativeHandle, useState, type Ref } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  canCurrentUserDeleteEvent,
  canCurrentUserEditEvent,
  type RecurrenceEditScope,
  type UserSettings,
  getInvitationResponseStatus,
} from "@workspace/calendar-core";
import type { CalendarEvent } from "@workspace/ui/components/calendar";
import { useIsMobile } from "@workspace/ui/hooks/use-mobile";
import { toast } from "@workspace/ui/lib/toast";

import { useSharedCalendarData } from "@/components/calendar-data-provider";
import { RecurringScopeModal } from "@/components/command-palette/recurring-scope-modal";
import { useCategories } from "@/hooks/use-categories";
import { useEventDeletePrompt } from "@/hooks/use-event-delete-prompt";
import { useEventForm } from "@/hooks/use-event-form";
import { useUnsavedWorkCheck } from "@/hooks/use-unsaved-work";
import {
  buildEventEditorEncryptionPreview,
  isRecurringEventDeleteCandidate,
} from "@/lib/event-editor-view-model";
import { getActiveE2eeSession } from "@/lib/e2ee-session";

import type { EventEditorMode } from "./command-palette-context";
import {
  downloadEventIcs,
  respondToEventInvitation,
} from "./event-editor/event-editor-invitation";
import { useEventEditorLivePreview } from "./event-editor/event-editor-preview";
import { EventConfirmDialog } from "./event-editor/event-confirm-dialog";
import { EventEditorView } from "./event-editor/event-editor-view";
import type { EventEditorInvitationResponseStatus } from "./event-editor/types";
import { useDiscardGuard } from "./event-editor/use-discard-guard";
import { useEffectEvent as useLatest } from "./event-editor/use-effect-event";

interface EventEditorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  eventToEdit?: CalendarEvent | null;
  onEventSaved?: () => void;
  onBack: () => void;
  localSettings: UserSettings;
  editorMode?: EventEditorMode;
  anchorPosition?: { x: number; y: number } | null;
  initialEventViewMode?: "view" | "edit" | "duplicate";
  updatePreviewEvent?: (updates: Partial<CalendarEvent>) => void;
  showBackButton?: boolean;
  keyboardActive?: boolean;
  closeHandleRef?: Ref<EventEditorCloseHandle>;
}

/** Lets a host surface that owns dismissal ask before discarding unsaved changes. */
export type EventEditorCloseHandle = {
  requestClose: () => void;
  /** Runs at once, or after the discard confirmation. */
  requestLeave: (run: () => void) => void;
};

function describeLeaving(stored: boolean, saving: boolean) {
  if (saving) {
    return {
      title: "Close while it’s saving?",
      description: "The event is still being saved. If that fails, what you typed is lost.",
      cancelLabel: "Keep open",
      confirmLabel: "Close anyway",
    };
  }
  return stored
    ? {
        title: "Discard your changes?",
        description: "Your edits to this event haven’t been saved.",
        cancelLabel: "Keep editing",
        confirmLabel: "Discard changes",
      }
    : {
        title: "Discard this event?",
        description: "The event hasn’t been saved yet.",
        cancelLabel: "Keep editing",
        confirmLabel: "Discard event",
      };
}

export function EventEditor({
  open,
  onOpenChange,
  eventToEdit,
  onEventSaved,
  onBack,
  localSettings,
  editorMode = "modal",
  anchorPosition = null,
  initialEventViewMode = "view",
  updatePreviewEvent,
  showBackButton = false,
  keyboardActive = true,
  closeHandleRef,
}: EventEditorProps) {
  const calendarData = useSharedCalendarData();
  const queryClient = useQueryClient();
  const { calendars } = calendarData;
  const { data: categories = [] } = useCategories(open);
  const eventForm = useEventForm({
    calendars,
    localSettings,
    onEventSaved,
  });
  const {
    eventAllDay,
    eventCalendarId,
    eventDescription,
    eventEndDate,
    eventEndTime,
    eventLocation,
    eventStartDate,
    eventStartTime,
    eventTitle,
    eventViewMode,
    handleEventSave: saveEvent,
    duplicateEvent,
    isRecurring,
    loadEventData,
    resetForm,
    selectedEvent,
    setEventViewMode,
    eventSaving,
  } = eventForm;
  const [inviteResponsePending, setInviteResponsePending] =
    useState<EventEditorInvitationResponseStatus | null>(null);
  const [showRecurringSaveModal, setShowRecurringSaveModal] = useState(false);
  // A delete or an answer can finish after another event was opened here.
  const stillShows = useLatest((eventId: string) => selectedEvent?.id === eventId);
  const deletePrompt = useEventDeletePrompt(calendarData, (deleted) => {
    if (!stillShows(deleted.id)) return;
    onEventSaved?.();
    onOpenChange(false);
  });
  const isMobile = useIsMobile();

  useEventEditorLivePreview({
    editorMode,
    eventAllDay,
    eventCalendarId,
    eventDescription,
    eventEndDate,
    eventEndTime,
    eventLocation,
    eventStartDate,
    eventStartTime,
    eventTitle,
    open,
    timezone: localSettings.timezone,
    updatePreviewEvent,
  });

  useEffect(() => {
    // The phone drawer clears the form itself once it has slid away.
    if (!open && !isMobile) {
      resetForm();
    }
  }, [isMobile, open, resetForm]);

  // Not an effect's dependency, because the form's functions change with every setting and loading again empties a new event.
  const showEvent = useEffectEvent((event: CalendarEvent, mode: EventEditorProps["initialEventViewMode"]) => {
    // A refreshed copy of the event being edited must not replace the edits.
    if (event.id && selectedEvent?.id === event.id && eventViewMode === "edit") return;

    if (mode === "duplicate") {
      duplicateEvent(event);
      return;
    }
    loadEventData(event);
    if (
      event.id &&
      mode === "edit" &&
      !event.isSynced &&
      !event.contentUnavailable &&
      canCurrentUserEditEvent(event)
    ) {
      setEventViewMode("edit");
    }
  });

  useEffect(() => {
    if (eventToEdit && open) showEvent(eventToEdit, initialEventViewMode);
  }, [eventToEdit, initialEventViewMode, open]);

  const showTimesAgain = useEffectEvent(() => {
    if (open && selectedEvent?.id && eventViewMode === "view") loadEventData(selectedEvent);
  });
  useEffect(() => showTimesAgain(), [localSettings.timezone]);

  const canEditSelectedEvent = selectedEvent
    ? canCurrentUserEditEvent(selectedEvent)
    : true;
  const isViewMode = eventViewMode === "view" || !canEditSelectedEvent;
  const confirmsDiscard = eventForm.isDirty && !isViewMode;
  useUnsavedWorkCheck(() => open && (confirmsDiscard || eventSaving));
  const discardGuard = useDiscardGuard(
    { confirms: confirmsDiscard, open, saving: eventSaving },
    (action) => {
      if (action === "close") {
        onOpenChange(false);
      } else if (action === "back") {
        onBack();
      } else if (typeof action === "object") {
        action.run();
      } else if (selectedEvent?.id) {
        setEventViewMode("view");
      } else {
        // The event was deleted elsewhere meanwhile, so nothing is left to view.
        onOpenChange(false);
      }
    },
    () => {
      // Either one also cuts the form loose from a save still running, which then can't touch what opens next.
      if (selectedEvent?.id) {
        // The event may have changed elsewhere while it was edited here.
        loadEventData(eventToEdit?.id === selectedEvent.id ? eventToEdit : selectedEvent);
      } else if (eventSaving) {
        resetForm();
      }
    },
  );
  useImperativeHandle(closeHandleRef, () => ({
    requestClose: () => discardGuard.requestLeave("close"),
    requestLeave: (run) => discardGuard.requestLeave({ run }),
  }));

  function save(scope?: RecurrenceEditScope) {
    // saveEvent toasts every failure path itself.
    void saveEvent(calendarData, scope, discardGuard.closeSaved).catch(() => undefined);
  }

  function handleEventSave() {
    if (selectedEvent && !canCurrentUserEditEvent(selectedEvent)) {
      toast.error("Imported invitation events are read-only for attendees.");
      return;
    }
    // A missing title or calendar reaches saveEvent, which names the fix in a toast.
    if (eventSaving || (selectedEvent?.id && deletePrompt.deletingId === selectedEvent.id)) {
      return;
    }
    discardGuard.cancel();
    // The recurring edit endpoint cannot clear a rule, so turning repeat off keeps the plain series update.
    const stopsRepeating = Boolean(selectedEvent?.recurrence) && !isRecurring;
    if (
      selectedEvent?.id &&
      eventTitle.trim() &&
      !stopsRepeating &&
      isRecurringEventDeleteCandidate(selectedEvent)
    ) {
      setShowRecurringSaveModal(true);
      return;
    }
    save();
  }

  function handleEventDelete() {
    if (!selectedEvent || eventSaving || deletePrompt.deletingId !== null) return;
    if (!selectedEvent.id || !canCurrentUserDeleteEvent(selectedEvent)) {
      toast.error("Synced calendar events cannot be deleted.");
      return;
    }
    deletePrompt.requestDelete(selectedEvent);
  }

  function handleInvitationResponse(
    status: EventEditorInvitationResponseStatus,
  ) {
    if (!selectedEvent?.id) {
      return;
    }
    const answeredId = selectedEvent.id;
    // respondToEventInvitation toasts every failure path itself.
    void respondToEventInvitation({
      event: selectedEvent,
      status,
      refetchEvents: calendarData.refetchEvents,
      queryClient,
      loadEventData: async (answered) => {
        if (stillShows(answeredId)) await loadEventData(answered);
      },
      onEventSaved,
      onClose: () => {
        if (stillShows(answeredId)) onOpenChange(false);
      },
      setPending: setInviteResponsePending,
    }).catch(() => undefined);
  }

  const invitationStatus = getInvitationResponseStatus(
    selectedEvent,
    canEditSelectedEvent,
  );
  const badgeItem = selectedEvent?.id
    ? selectedEvent
    : buildEventEditorEncryptionPreview({
        hasActiveEncryptionSession: getActiveE2eeSession() !== null,
      });
  const dialogTitle = !selectedEvent?.id
    ? "Create event"
    : isViewMode
      ? "Event details"
      : "Edit event";

  return (
    <EventEditorView
      anchorPosition={anchorPosition}
      badgeItem={badgeItem}
      calendars={calendars}
      categories={categories}
      confirmsDiscard={confirmsDiscard || eventSaving}
      dialogTitle={dialogTitle}
      eventForm={eventForm}
      flags={{
        canEdit: canEditSelectedEvent,
        isRecurring,
        isViewMode,
      }}
      handleEventDelete={handleEventDelete}
      handleEventDownloadIcs={() => {
        if (selectedEvent) {
          downloadEventIcs(selectedEvent, {
            calendarName: calendars.find(
              (calendar) => calendar.id === selectedEvent.calendarId,
            )?.name,
            timezone: localSettings.timezone,
          });
        }
      }}
      handleEventSave={handleEventSave}
      handleInvitationResponse={handleInvitationResponse}
      invitationResponsePending={inviteResponsePending}
      invitationStatus={invitationStatus}
      keyboardActive={keyboardActive}
      layout={
        isMobile
          ? "mobile"
          : editorMode === "popover" && anchorPosition
            ? "popover"
            : showBackButton
              ? "embedded"
              : "panel"
      }
      localSettings={localSettings}
      onBack={() => discardGuard.requestLeave("back")}
      onCancelEdit={() => discardGuard.requestLeave("view")}
      onLeaveThen={(run) => discardGuard.requestLeave({ run })}
      onOpenChange={(nextOpen) =>
        nextOpen ? onOpenChange(true) : discardGuard.requestLeave("close")
      }
      open={open}
      recurringModal={
        <>
          <EventConfirmDialog
            {...discardGuard.dialog}
            {...describeLeaving(Boolean(selectedEvent?.id), eventSaving)}
          />
          <EventConfirmDialog {...deletePrompt.confirmPrompt} />
          <RecurringScopeModal {...deletePrompt.scopePrompt} />
          <RecurringScopeModal
            open={showRecurringSaveModal}
            onOpenChange={setShowRecurringSaveModal}
            action="edit"
            eventTitle={eventTitle}
            onSelect={(scope) => {
              setShowRecurringSaveModal(false);
              save(scope);
            }}
            loading={eventSaving}
          />
        </>
      }
    />
  );
}
