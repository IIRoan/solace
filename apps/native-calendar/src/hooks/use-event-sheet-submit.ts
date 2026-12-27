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

// Zero would make the cache restart its timer without end while the change waits.
const FORGET_AFTER_MS = 1000;

/** Counts a failed event as unsaved work, so signing out asks first, until the result is called. */
function holdUnsavedEvent(queryClient: QueryClient): () => void {
  let release: () => void = () => undefined;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  queryClient
    .getMutationCache()
    .build(queryClient, { mutationFn: () => waiting, networkMode: "always", gcTime: FORGET_AFTER_MS })
    .execute(undefined)
    .catch(() => undefined);
  return release;
}

/** A form opened on an occurrence starts with the rule of its series, which must not repeat the row that occurrence can have by now. */
function withoutSeriesRule({ request, fields, ...submission }: EventFormSubmission): EventFormSubmission {
  const { recurrence: _rule, ...content } = request;
  return { ...submission, request: content, fields: { ...fields, recurrenceRule: null } };
}

/** What was typed into an event that is gone, to save as a new one; saving would mail every guest, so only those added just now stay. */
function draftOfGoneEvent({ fields }: EventFormSubmission): EventSheetDraft {
  const participants = fields.participants.filter((guest) => guest.invite);
  const leavesGuestsOut = fields.participants.some((guest) => !guest.invite && guest.role !== "organizer");
  const error = "This event is no longer available. Save to add it as a new event";
  return {
    fields: { ...fields, participants },
    error: leavesGuestsOut ? `${error}, and invite its guests again.` : `${error}.`,
  };
}

/** Closes the sheet at once and saves behind it; a save that fails offers back exactly what was typed. */
export function useEventSheetSubmit({
  mode,
  event,
  openedAt,
  editScope,
  ownRule,
  unreadReminders,
  onDismiss,
  onReopen,
}: {
  mode: EventSheetMode | null;
  event?: CalendarEvent;
  openedAt: number;
  editScope?: RecurrenceEditScope;
  /** A repeat rule in the form was chosen there, not taken from the series of the occurrence it opened on. */
  ownRule: boolean;
  /** The reminders the form opened with because the saved ones could not be read. */
  unreadReminders?: number[];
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
    (submitted: EventFormSubmission) => {
      const submission = editScope === "this_only" && !ownRule ? withoutSeriesRule(submitted) : submitted;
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
          sharedId: mode.sharedId,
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
        unreadReminders,
        onSaved: editing?.onSaved,
        onFailed: (error, missing) => {
          const onSaved = editing?.onSaved;
          if (missing === "never-stored") {
            offer({ type: "create", eventId: event.id, onSaved, draft: { fields: submitted.fields, error } });
          } else if (missing === "deleted") {
            // A date of a list finds its event only under the id it already had.
            const eventId = onSaved ? event.id : newClientEntityId();
            offer({ type: "create", eventId, sharedId: !!onSaved, onSaved, draft: draftOfGoneEvent(submission) });
          } else {
            offer({
              type: "edit",
              eventId: event.id,
              scope: editScope,
              newEventId,
              onSaved,
              onDeleted: editing?.onDeleted,
              draft: draftOf(error),
            });
          }
        },
      });
    },
    [mode, event, openedAt, editScope, ownRule, unreadReminders, onDismiss, onReopen, queryClient, toast, createEvent, updateEvent],
  );
}
