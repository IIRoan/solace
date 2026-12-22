import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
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

/** Closes the sheet at once and saves behind it; a save that fails offers back exactly what was typed. */
export function useEventSheetSubmit({
  mode,
  event,
  openedAt,
  editScope,
  onDismiss,
  onRefuse,
  onReopen,
}: {
  mode: EventSheetMode | null;
  event?: CalendarEvent;
  openedAt: number;
  editScope?: RecurrenceEditScope;
  onDismiss: () => void;
  /** The event cannot be saved right now, so the form stays open and says why. */
  onRefuse: (message: string) => void;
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
      const offer = (draftMode: EventSheetMode) =>
        toast(`Couldn't save “${submission.request.title}”`, "error", {
          duration: null,
          action: {
            label: "Open",
            onPress: () => onReopen(draftMode, () => offer(draftMode)),
          },
        });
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
        onRefuse(refusal ?? EVENT_UNAVAILABLE_NOTICE);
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
    [mode, event, openedAt, editScope, onDismiss, onRefuse, onReopen, queryClient, toast, createEvent, updateEvent],
  );
}
