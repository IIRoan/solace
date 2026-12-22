import { useCallback } from "react";
import { Alert } from "react-native";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  newClientEntityId,
  type CalendarEvent,
  type RecurrenceEditScope,
} from "@workspace/calendar-core";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { useRecentContacts } from "@workspace/native-core/hooks/use-recent-contacts";
import type { EventFormSubmission } from "@/components/event/EventForm";
import type { EventSheetDraft, EventSheetMode } from "@/components/event/EventSheet";
import { useReminderTitleEncryptor } from "./use-reminder-title-encryptor";
import { seriesRefusal } from "@/lib/pending-event-writes";
import {
  useCreateEventMutation,
  useUpdateEventMutation,
} from "./use-event-sheet-mutations";

const EVENT_UNAVAILABLE_NOTICE =
  "This event isn't loaded, so your changes aren't saved yet. Check your connection and try again.";

/** Counts a failed event as unsaved work, so signing out asks first, until the result is called. */
function holdUnsavedEvent(queryClient: QueryClient): () => void {
  let release: () => void = () => undefined;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  queryClient
    .getMutationCache()
    .build(queryClient, { mutationFn: () => waiting, networkMode: "always", gcTime: 0 })
    .execute(undefined)
    .catch(() => undefined);
  return release;
}

/** Closes the sheet at once and saves behind it; a save that fails offers back exactly what was typed. */
export function useEventSheetSubmit({
  mode,
  event,
  openedAt,
  editScope,
  onDismiss,
  onReopen,
}: {
  mode: EventSheetMode | null;
  event?: CalendarEvent;
  openedAt: number;
  editScope?: RecurrenceEditScope;
  onDismiss: () => void;
  /** `keepWaiting` puts the offer back when another open form is kept instead. */
  onReopen: (mode: EventSheetMode, keepWaiting: () => void) => void;
}) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { toast } = useToast();
  const { recordUsage } = useRecentContacts();
  const encryptReminderTitle = useReminderTitleEncryptor();
  const { mutate: createEvent } = useCreateEventMutation({
    userId: user?.id,
    userEmail: user?.email,
    encryptReminderTitle,
    recordUsage,
  });
  const { mutate: updateEvent } = useUpdateEventMutation({
    userEmail: user?.email,
    encryptReminderTitle,
    recordUsage,
  });

  return useCallback(
    (submission: EventFormSubmission) => {
      const offer = (draftMode: EventSheetMode) => {
        const release = holdUnsavedEvent(queryClient);
        const reopen = () => {
          release();
          onReopen(draftMode, () => offer(draftMode));
        };
        toast(`Couldn't save “${submission.request.title}”`, "error", {
          duration: null,
          action: { label: "Open", onPress: reopen },
          onDismiss: () =>
            Alert.alert(
              draftMode.type === "create" ? "Discard this event?" : "Discard your changes?",
              draftMode.type === "create" ? "The event isn't saved." : "They aren't saved.",
              [
                { text: "Open Event", onPress: reopen },
                { text: "Discard", style: "destructive", onPress: release },
              ],
            ),
        });
      };
      const draftOf = (error: string): EventSheetDraft => ({ fields: submission.fields, error });

      if (mode?.type === "create") {
        const eventId = mode.eventId ?? newClientEntityId();
        onDismiss();
        createEvent({
          ...submission,
          eventId,
          onSaved: mode.onSaved,
          onFailed: (error) => offer({ ...mode, eventId, draft: draftOf(error) }),
        });
        return;
      }
      const refusal = event
        ? seriesRefusal(queryClient, event, mode?.eventId ?? event.id, openedAt)
        : EVENT_UNAVAILABLE_NOTICE;
      if (!event || refusal) {
        toast(refusal ?? EVENT_UNAVAILABLE_NOTICE, "error");
        return;
      }
      const editing = mode?.type === "edit" ? mode : undefined;
      // The failed try can have been stored after all, so only the same change may take its id again.
      const proposedId = editing?.scope === editScope ? editing?.newEventId : undefined;
      const newEventId = editScope && (proposedId ?? newClientEntityId());
      onDismiss();
      updateEvent({
        ...submission,
        event,
        editScope,
        newEventId,
        onSaved: editing?.onSaved,
        onFailed: (error, neverStored) =>
          offer(
            neverStored
              ? { type: "create", eventId: event.id, onSaved: editing?.onSaved, draft: draftOf(error) }
              : {
                  type: "edit",
                  eventId: event.id,
                  scope: editScope,
                  newEventId,
                  onSaved: editing?.onSaved,
                  onDeleted: editing?.onDeleted,
                  draft: draftOf(error),
                },
          ),
      });
    },
    [mode, event, openedAt, editScope, onDismiss, onReopen, queryClient, toast, createEvent, updateEvent],
  );
}
