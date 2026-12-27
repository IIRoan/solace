import { useCallback, useMemo, useRef, useState } from "react";
import { Alert, Keyboard } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import {
  resolveRecurringEventTarget,
  type CalendarEvent,
  type CreateEventRequest,
  type RecurrenceDeleteScope,
  type RecurrenceEditScope,
} from "@workspace/calendar-core";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { useEventDuplicate } from "@/hooks/use-event-duplicate";
import { useEventIcsExport } from "@/hooks/use-event-ics-export";
import { useUserTimeFormat } from "@workspace/native-core/hooks/use-user-time-format";
import { seriesRefusal } from "@/lib/pending-event-writes";
import {
  useDeleteEventMutation,
  useRespondToInvitationMutation,
} from "@/hooks/use-event-sheet-mutations";
import { useEventSheetSubmit } from "@/hooks/use-event-sheet-submit";
import { useRecurringScopeActions } from "@/hooks/use-recurring-scope-actions";
import { useEventSheetData } from "@/hooks/use-event-sheet-data";
import {
  BottomSheet,
  type BottomSheetHandle,
} from "@workspace/native-core/components/BottomSheet";
import { CenteredLoader } from "@workspace/native-core/components/ui/loading";
import { LoadError } from "@workspace/native-core/components/ui/LoadError";
import type { EventFormHandle } from "./EventForm";
import { EventSheetForm } from "./EventSheetForm";
import type { EventFormFields } from "./use-event-form-state";
import { resolveEventSheetDetails } from "./event-detail-utils";
import { resolveEventSheetViewActions } from "./event-sheet-view-actions";
import { createEventSheetStyles } from "./event-sheet-styles";
import { EventDetailsView } from "./EventDetailsView";
import { EventSheetHeader } from "./EventSheetHeader";
import { RecurringScopeModal } from "./RecurringScopeModal";

const SNAP_POINTS = { view: [0.72], edit: [0.92] };

export type EventSheetMode =
  | {
      type: "create";
      date?: string;
      hour?: string;
      /** UTC ISO instants of a swept range; they win over `date` and `hour`. */
      start?: string;
      end?: string;
      /** A copy of another event; it wins over every other seed. */
      duplicate?: EventSheetDuplicate;
      /** Fields the new event starts with, like a list idea's title and place; time and reminders keep their defaults. */
      values?: Partial<CreateEventRequest>;
      /** Hears of the event once it is saved, like a list date keeping its day. */
      onSaved?: (event: CalendarEvent) => void;
      /** The id the new event takes, like a list date's keyed one. */
      eventId?: string;
      /** Another device can make its own event under `eventId`, as for a date that was planned before. */
      sharedId?: boolean;
      draft?: EventSheetDraft;
    }
  | { type: "view"; eventId: string }
  | {
      type: "edit";
      eventId: string;
      scope?: RecurrenceEditScope;
      /** The id an earlier, failed save of this occurrence already proposed. */
      newEventId?: string;
      onSaved?: (event: CalendarEvent) => void;
      onDeleted?: () => void;
      draft?: EventSheetDraft;
    };

/** An event whose save failed: what was typed and why it was refused. */
export type EventSheetDraft = {
  fields: EventFormFields;
  error: string;
};

export type EventSheetDuplicate = {
  values: Partial<CreateEventRequest>;
  reminders: number[];
};

export interface EventSheetProps {
  visible: boolean;
  mode: EventSheetMode | null;
  presentKey?: number;
  onDismiss: () => void;
  onCloseComplete?: () => void;
  onDuplicate: (duplicate: EventSheetDuplicate) => void;
  onReopen: (mode: EventSheetMode) => void;
}

interface EventSheetEditState {
  mode: EventSheetMode | null;
  viewMode: "view" | "edit";
  editScope?: RecurrenceEditScope;
  /** What a failed save left to continue from, until it is discarded. */
  draft?: EventSheetDraft;
  openedAt: number;
  /** The form is on screen, so nothing that loads later may replace it and what was typed. */
  formShown: boolean;
  /** A repeat rule in the form on screen was chosen there: it started from a draft or an occurrence's own row, not from a series. */
  ownRule: boolean;
  /** What the form on screen started from because the saved reminders could not be read. */
  unreadReminders?: number[];
  /** Saved or deleted and closing, so a second tap does nothing; opening the next event clears it. */
  submitted: boolean;
}

function editStateForMode(mode: EventSheetMode | null): EventSheetEditState {
  return {
    mode,
    viewMode: mode?.type === "view" ? "view" : "edit",
    editScope: mode?.type === "edit" ? mode.scope : undefined,
    draft: mode?.type === "view" ? undefined : mode?.draft,
    openedAt: Date.now(),
    formShown: false,
    ownRule: false,
    submitted: false,
  };
}

function draftErrors(draft: EventSheetDraft | undefined): string[] {
  return draft ? [draft.error] : [];
}

/** A form on screen stays there, whatever loads or goes away after it; the state of the sheet before it says nothing about this one. */
function hasEditForm(state: EventSheetEditState, mode: EventSheetMode | null, loaded: boolean): boolean {
  return (
    state.mode === mode &&
    state.viewMode === "edit" &&
    (loaded || !!state.draft || state.formShown)
  );
}

function confirmDiscardEvent(
  isCreate: boolean,
  discard: () => void,
  keepEditing?: () => void,
) {
  Alert.alert(
    isCreate ? "Discard this event?" : "Discard your changes?",
    undefined,
    [
      { text: "Keep Editing", style: "cancel", onPress: keepEditing },
      {
        text: isCreate ? "Discard Event" : "Discard Changes",
        style: "destructive",
        onPress: discard,
      },
    ],
  );
}

export function EventSheet({
  visible,
  mode,
  presentKey,
  onDismiss,
  onCloseComplete,
  onDuplicate,
  onReopen,
}: EventSheetProps) {
  const queryClient = useQueryClient();
  const { theme } = useTheme();
  const { toast } = useToast();
  const styles = useMemo(() => createEventSheetStyles(theme), [theme]);
  const bottomSheetRef = useRef<BottomSheetHandle>(null);
  const formRef = useRef<EventFormHandle>(null);

  const [editState, setEditState] = useState(() => editStateForMode(null));
  // Reset during render, not in an effect, so the body mounts in its final mode before the open slide starts.
  if (editState.mode !== mode) {
    setEditState(editStateForMode(mode));
  }
  const { viewMode, editScope, draft, openedAt, formShown, ownRule, submitted, unreadReminders } = editState;

  const viewing = viewMode === "view";
  const {
    isCreate,
    eventId,
    event,
    refetchEvent,
    calendars,
    settings,
    categories,
    reminders,
    remindersLoading,
    remindersUnread,
    timezone,
    isLoading: dataLoading,
  } = useEventSheetData(mode, visible, !viewing);
  const timeFormat = useUserTimeFormat();
  const isLoading = dataLoading && !formShown;
  const hasForm = hasEditForm(editState, mode, isCreate || !!event);
  const editing = hasForm && !isLoading;
  if (editing && !formShown) {
    setEditState((current) => ({
      ...current,
      formShown: true,
      ownRule: !!current.draft || !!resolveRecurringEventTarget(event)?.detachedEventId,
      unreadReminders: remindersUnread ? reminders : undefined,
    }));
  }

  const confirmDiscard = useCallback(
    (discard: () => void, keepEditing?: () => void) => {
      if (formRef.current?.isDirty()) {
        confirmDiscardEvent(isCreate, discard, keepEditing);
      } else {
        discard();
      }
    },
    [isCreate],
  );

  // Closes directly, not through the sheet's dismiss, which would ask to discard a just-saved form.
  const dismissSheet = useCallback(() => {
    Keyboard.dismiss();
    onDismiss();
  }, [onDismiss]);

  // A swipe has already slid the sheet away, so keeping the edits brings it back.
  const handleSheetDismissRequest = useCallback(
    () =>
      confirmDiscard(dismissSheet, () => bottomSheetRef.current?.snapTo(0)),
    [confirmDiscard, dismissSheet],
  );

  const finishSheet = useCallback(() => {
    setEditState((current) => ({ ...current, submitted: true }));
    dismissSheet();
  }, [dismissSheet]);

  // Another event can be half typed by the time a failed one is opened again.
  const reopenDraft = useCallback(
    (draftMode: EventSheetMode, keepWaiting: () => void) => {
      if (formRef.current?.isDirty()) {
        confirmDiscardEvent(false, () => onReopen(draftMode), keepWaiting);
      } else {
        onReopen(draftMode);
      }
    },
    [onReopen],
  );

  const handleSubmit = useEventSheetSubmit({
    mode,
    event,
    openedAt,
    editScope,
    ownRule,
    unreadReminders,
    onDismiss: finishSheet,
    onReopen: reopenDraft,
  });

  const { mutate: deleteEvent } = useDeleteEventMutation();
  const handleDelete = useCallback(
    ({ scope }: { scope?: RecurrenceDeleteScope }) => {
      if (!event) return;
      const refusal = seriesRefusal(queryClient, event, eventId ?? event.id, openedAt);
      if (refusal) {
        toast(refusal, "error");
        return;
      }
      finishSheet();
      deleteEvent({
        event,
        scope,
        // The rest of the series is still there after one occurrence went.
        onDeleted: mode?.type === "edit" && scope !== "this_only" ? mode.onDeleted : undefined,
      });
    },
    [queryClient, event, eventId, openedAt, mode, deleteEvent, finishSheet, toast],
  );

  const rsvpMutation = useRespondToInvitationMutation({
    eventId,
    onDismiss: dismissSheet,
  });

  const handleCancel = useCallback(() => {
    if (event) {
      confirmDiscard(() => {
        setEditState((current) => ({
          ...current,
          viewMode: "view",
          draft: undefined,
          formShown: false,
        }));
      });
    } else {
      confirmDiscard(dismissSheet);
    }
  }, [event, confirmDiscard, dismissSheet]);

  const startEdit = useCallback(
    (scope?: RecurrenceEditScope) => {
      const refusal = event && seriesRefusal(queryClient, event, eventId ?? event.id, openedAt);
      if (refusal) {
        toast(refusal, "error");
        return;
      }
      setEditState((current) => ({
        ...current,
        viewMode: "edit",
        editScope: scope,
      }));
    },
    [queryClient, event, eventId, openedAt, toast],
  );
  const {
    scopeAction,
    scopeVisible,
    closeScopePrompt,
    handleEditPress,
    handleDeletePress,
    handleScopeSelect,
  } = useRecurringScopeActions({
    event,
    onStartEdit: startEdit,
    onDelete: handleDelete,
  });

  const isPending = submitted || rsvpMutation.isPending;
  const details = resolveEventSheetDetails(event, calendars, categories);
  const viewActions = resolveEventSheetViewActions(isLoading ? null : event);
  const duplicateEvent = useEventDuplicate({
    event,
    calendars,
    reminders,
    remindersLoading,
    timezone,
    onDuplicate,
  });
  const { exporting, exportIcs } = useEventIcsExport(
    event,
    details.calendar?.name,
    timezone,
  );

  return (
    <>
      <BottomSheet
        ref={bottomSheetRef}
        visible={visible}
        presentKey={presentKey}
        onDismiss={handleSheetDismissRequest}
        onCloseComplete={onCloseComplete}
        snapPoints={SNAP_POINTS[viewMode]}
      >
        <EventSheetHeader
          styles={styles}
          editing={editing}
          isCreate={isCreate}
          isPending={isPending}
          calendar={details.calendar}
          viewActions={viewActions}
          onCancel={handleCancel}
          onSave={() => formRef.current?.submit()}
          onEdit={handleEditPress}
          onDelete={handleDeletePress}
          onClose={dismissSheet}
        />
        {isLoading ? (
          <CenteredLoader theme={theme} message="Loading…" />
        ) : viewing && event ? (
          <EventDetailsView
            event={event}
            styles={styles}
            resolvedTimezone={timezone}
            timeFormat={timeFormat}
            recurrenceLabel={details.recurrenceLabel}
            categoryInfo={details.category}
            eventReminders={reminders}
            viewActions={viewActions}
            isPending={isPending}
            exporting={exporting}
            onRespond={rsvpMutation.mutate}
            onDuplicate={duplicateEvent}
            onExport={exportIcs}
          />
        ) : !hasForm ? (
          <LoadError
            title="Couldn't load this event"
            onRetry={() => {
              // repo-rules-allow async-promise-handling: a refetch reports its failure on the query and never rejects.
              void refetchEvent();
            }}
          />
        ) : (
          <EventSheetForm
            key={presentKey}
            ref={formRef}
            mode={mode}
            event={event}
            draft={draft?.fields}
            reminders={reminders}
            settings={settings}
            timezone={timezone}
            timeFormat={timeFormat}
            calendars={calendars}
            categories={categories}
            serverErrors={draftErrors(draft)}
            isSubmitting={isPending}
            onSubmit={handleSubmit}
            onCancel={handleCancel}
            styles={styles}
          />
        )}
      </BottomSheet>

      <RecurringScopeModal
        action={scopeAction}
        visible={scopeVisible}
        styles={styles}
        onSelect={handleScopeSelect}
        onClose={closeScopePrompt}
      />
    </>
  );
}
