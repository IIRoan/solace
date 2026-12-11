import { useCallback, useMemo, useRef, useState } from "react";
import { Alert, Keyboard, Text, View } from "react-native";
import type {
  CalendarEvent,
  CreateEventRequest,
  RecurrenceEditScope,
} from "@workspace/calendar-core";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useEventDuplicate } from "../../hooks/use-event-duplicate";
import { useEventIcsExport } from "../../hooks/use-event-ics-export";
import { useUserTimeFormat } from "@workspace/native-core/hooks/use-user-time-format";
import { isOptimisticId } from "../../lib/optimistic-events";
import {
  useDeleteEventMutation,
  useRespondToInvitationMutation,
} from "../../hooks/use-event-sheet-mutations";
import { useEventSheetSubmit } from "../../hooks/use-event-sheet-submit";
import { useRecurringScopeActions } from "../../hooks/use-recurring-scope-actions";
import { useEventSheetData } from "../../hooks/use-event-sheet-data";
import {
  BottomSheet,
  type BottomSheetHandle,
} from "@workspace/native-core/components/BottomSheet";
import { CenteredLoader } from "@workspace/native-core/components/ui/loading";
import type { EventFormHandle } from "./EventForm";
import { EventSheetForm } from "./EventSheetForm";
import { resolveEventSheetDetails } from "./event-detail-utils";
import { resolveEventSheetViewActions } from "./event-sheet-view-actions";
import { createEventSheetStyles } from "./event-sheet-styles";
import { EventDetailsView } from "./EventDetailsView";
import { EventSheetHeader } from "./EventSheetHeader";
import { RecurringScopeModal } from "./RecurringScopeModal";

const VIEW_SNAP_POINTS = [0.72];
const EDIT_SNAP_POINTS = [0.92];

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
    }
  | { type: "view"; eventId: string }
  | {
      type: "edit";
      eventId: string;
      scope?: RecurrenceEditScope;
      onSaved?: (event: CalendarEvent) => void;
      onDeleted?: () => void;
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
}

interface EventSheetEditState {
  mode: EventSheetMode | null;
  viewMode: "view" | "edit";
  editScope?: RecurrenceEditScope;
}

function editStateForMode(mode: EventSheetMode | null): EventSheetEditState {
  return {
    mode,
    viewMode: mode?.type === "view" ? "view" : "edit",
    editScope: mode?.type === "edit" ? mode.scope : undefined,
  };
}

/** What the sheet's opener asked of the event: hearing once it is saved or deleted, and a new one's id; a viewed event reports nothing. */
function modeListeners(mode: EventSheetMode | null) {
  return {
    onSaved: mode?.type === "view" ? undefined : mode?.onSaved,
    onDeleted: mode?.type === "edit" ? mode.onDeleted : undefined,
    newEventId: mode?.type === "create" ? mode.eventId : undefined,
  };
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
}: EventSheetProps) {
  const { theme } = useTheme();
  const styles = useMemo(() => createEventSheetStyles(theme), [theme]);
  const bottomSheetRef = useRef<BottomSheetHandle>(null);
  const formRef = useRef<EventFormHandle>(null);

  const [serverErrors, setServerErrors] = useState<string[]>([]);
  const [editState, setEditState] = useState(() => editStateForMode(null));
  // Reset during render, not in an effect, so the body mounts in its final mode before the open slide starts.
  if (editState.mode !== mode) {
    setEditState(editStateForMode(mode));
    setServerErrors([]);
  }
  const { viewMode, editScope } = editState;

  const viewing = viewMode === "view";
  const {
    isCreate,
    eventId,
    event,
    calendars,
    settings,
    categories,
    reminders,
    remindersLoading,
    timezone,
    isLoading,
  } = useEventSheetData(mode, visible, !viewing);
  const timeFormat = useUserTimeFormat();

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
    setServerErrors([]);
    onDismiss();
  }, [onDismiss]);

  // A swipe has already slid the sheet away, so keeping the edits brings it back.
  const handleSheetDismissRequest = useCallback(
    () =>
      confirmDiscard(dismissSheet, () => bottomSheetRef.current?.snapTo(0)),
    [confirmDiscard, dismissSheet],
  );

  const { handleSubmit, isSubmitting } = useEventSheetSubmit({
    isCreate,
    event,
    editScope,
    onDismiss: dismissSheet,
    onServerErrors: setServerErrors,
    onSaved: modeListeners(mode).onSaved,
    newEventId: modeListeners(mode).newEventId,
  });

  const deleteMutation = useDeleteEventMutation({
    event,
    onDismiss: dismissSheet,
    onDeleted: modeListeners(mode).onDeleted,
  });

  const rsvpMutation = useRespondToInvitationMutation({
    eventId,
    onDismiss: dismissSheet,
  });

  const handleCancel = useCallback(() => {
    if (event) {
      confirmDiscard(() => {
        setEditState((current) => ({ ...current, viewMode: "view" }));
        setServerErrors([]);
      });
    } else {
      confirmDiscard(dismissSheet);
    }
  }, [event, confirmDiscard, dismissSheet]);

  const { mutate: deleteEvent } = deleteMutation;
  const startEdit = useCallback(
    (scope?: RecurrenceEditScope) =>
      setEditState((current) => ({
        ...current,
        viewMode: "edit",
        editScope: scope,
      })),
    [],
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
    onDelete: deleteEvent,
  });

  const isPending =
    isSubmitting || deleteMutation.isPending || rsvpMutation.isPending;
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
        snapPoints={viewing ? VIEW_SNAP_POINTS : EDIT_SNAP_POINTS}
      >
        <EventSheetHeader
          styles={styles}
          editing={!isLoading && !viewing}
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
            serverErrors={serverErrors}
            viewActions={viewActions}
            isPending={isPending}
            exporting={exporting}
            onRespond={rsvpMutation.mutate}
            onDuplicate={duplicateEvent}
            onExport={isOptimisticId(event.id) ? null : exportIcs}
          />
        ) : viewing ? (
          <View style={styles.viewBody}>
            <Text style={styles.rowText}>Couldn't load this event.</Text>
          </View>
        ) : (
          <EventSheetForm
            ref={formRef}
            mode={mode}
            event={event}
            editScope={editScope}
            reminders={reminders}
            settings={settings}
            timezone={timezone}
            timeFormat={timeFormat}
            calendars={calendars}
            categories={categories}
            serverErrors={serverErrors}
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
