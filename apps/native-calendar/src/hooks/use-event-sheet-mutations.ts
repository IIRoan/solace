import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  getErrorMessage,
  isApiError,
  isEventNotFoundError,
  resolveRecurringEventTarget,
  storedEventId,
  type CalendarEvent,
  type RecentContactContext,
  type RecentContactUsageInput,
  type RecurrenceDeleteScope,
  type RecurrenceEditScope,
} from "@workspace/calendar-core";
import {
  persistRecurringEventDelete,
  persistRecurringEventEdit,
} from "@workspace/calendar-client";
import { invalidateEventTrash } from "@workspace/calendar-client/event-trash-query-options";
import { calendarApiService } from "@workspace/native-core/lib/api";
import { toastOperationWarnings } from "@workspace/native-core/lib/operation-warnings";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { extractRecentContactEntries } from "@workspace/native-core/lib/record-recent-contacts";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import type { EventFormSubmission } from "@/components/event/EventForm";
import {
  persistEventReminderNotifications,
  type ReminderTitleEncryptor,
} from "@/lib/event-reminder-notifications";
import {
  buildOptimisticEvent,
  findCachedEvent,
  invalidateWrittenEvent,
  optimisticEventEdit,
  optimisticallyInsertEvent,
  optimisticallyPatchEvent,
  optimisticallyRemoveEvent,
} from "@/lib/optimistic-events";
import {
  EVENT_WRITES,
  beginEventWrite,
  currentEvent,
  editedEventOutcome,
  settleEventWrite,
  wasNeverStored,
} from "@/lib/pending-event-writes";
import { useRestoreTrashedEvent } from "./use-event-trash";

/** A write carries what it needs, because its sheet has closed and may show another event by the time it settles. */
interface EventWrite extends EventFormSubmission {
  onSaved?: (event: CalendarEvent) => void;
  /** Hears why the event was not saved, so what was typed can be offered back, and why there is nothing to change when that is so. */
  onFailed: (message: string, missing?: "never-stored" | "deleted") => void;
}

export interface CreateEventWrite extends EventWrite {
  eventId: string;
}

export interface UpdateEventWrite extends EventWrite {
  event: CalendarEvent;
  editScope?: RecurrenceEditScope;
  /** The id a detached occurrence or split-off half takes, kept over retries. */
  newEventId?: string;
}

interface EventSaveContext {
  userEmail: string | undefined;
  encryptReminderTitle: ReminderTitleEncryptor;
  recordUsage: (
    entries: RecentContactUsageInput[],
    context: RecentContactContext,
  ) => void;
}

/** Ids under which a create of this device was stored, or may have been because its answer was lost. */
const possiblyStored = new Set<string>();

function isRefused(error: unknown): boolean {
  return isApiError(error) && error.statusCode >= 400 && error.statusCode < 500 && error.statusCode !== 408;
}

/** A conflict on a repeated create means its earlier try was stored; on a first one another device made the event, as for a date of a list. */
async function createOrFinishEvent({ request, eventId }: CreateEventWrite) {
  try {
    const created = await calendarApiService.createEvent(request, eventId);
    possiblyStored.add(eventId);
    return created;
  } catch (error) {
    if (!isRefused(error)) possiblyStored.add(eventId);
    if (!isApiError(error) || error.statusCode !== 409) throw error;
    if (!possiblyStored.has(eventId)) {
      throw new Error("This event is already in your calendar. Open it there to change it.");
    }
    // Everyone on a new event was put there on this device; the server mails only guests it did not have yet.
    const participants = request.participants?.map((guest) => ({ ...guest, invite: true as const }));
    return calendarApiService.updateEvent(eventId, { ...request, ...(participants ? { participants } : {}) });
  }
}

export function useCreateEventMutation({
  userId,
  userEmail,
  encryptReminderTitle,
  recordUsage,
}: EventSaveContext & { userId: string | undefined }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    scope: EVENT_WRITES,
    // Reminders belong to the same write, so an edit made meanwhile saves its own after them.
    mutationFn: async (write: CreateEventWrite) => {
      const saved = await createOrFinishEvent(write);
      await persistEventReminderNotifications(
        saved.id,
        write.request.title,
        write.reminders,
        encryptReminderTitle,
      );
      return saved;
    },
    onMutate: async ({ request, eventId }) => {
      const optimistic = buildOptimisticEvent(request, userId ?? "", eventId);
      const write = beginEventWrite(queryClient, optimistic);
      await optimisticallyInsertEvent(queryClient, optimistic);
      return { write };
    },
    onSuccess: (savedEvent, { request, onSaved }, { write }) => {
      const outcome = { saved: savedEvent, touched: [savedEvent] };
      if (!settleEventWrite(queryClient, write, outcome)) return;
      queryClient.invalidateQueries({
        queryKey: QUERY_KEYS.eventNotifications(savedEvent.id),
      });
      const entries = extractRecentContactEntries(
        request.participants,
        userEmail,
      );
      if (entries.length > 0) {
        recordUsage(entries, "calendar");
      }
      toast("Event created");
      toastOperationWarnings(toast, savedEvent);
      onSaved?.(savedEvent);
    },
    onError: (err: unknown, { onFailed }, context) => {
      if (!context) return;
      // The server can have stored it before the answer was lost, so what is on screen is read again.
      const outcome = { failed: true, touched: [context.write.event] };
      if (!settleEventWrite(queryClient, context.write, outcome)) return;
      onFailed(getErrorMessage(err, "Failed to create event"), "never-stored");
    },
  });
}

export function useUpdateEventMutation({
  userEmail,
  encryptReminderTitle,
  recordUsage,
}: EventSaveContext) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    scope: EVENT_WRITES,
    mutationFn: async ({ event: shown, editScope, newEventId, request, reminders }: UpdateEventWrite) => {
      const event = currentEvent(queryClient, shown, editScope);
      const { recurrence: _rule, ...content } = request;
      // An occurrence opened as part of its series carries that series' rule, and may have a row of its own by now.
      const isOccurrence = editScope === "this_only" && !resolveRecurringEventTarget(shown)?.detachedEventId;
      const updates = isOccurrence ? content : request;
      const saved = editScope
        ? await persistRecurringEventEdit(calendarApiService, {
            event,
            scope: editScope,
            updates,
            newEventId,
          })
        : await calendarApiService.updateEvent(event.id, updates);
      await persistEventReminderNotifications(
        saved.id,
        request.title,
        reminders,
        encryptReminderTitle,
      );
      return saved;
    },
    onMutate: async ({ event, editScope, request }) => {
      const write = beginEventWrite(queryClient, event, editScope);
      // Opened again before this is saved, the form must not start from the reminders it replaces.
      // repo-rules-allow async-promise-handling: the read waits for this very write and reports its failure on the query.
      void queryClient.resetQueries({
        queryKey: QUERY_KEYS.eventNotifications(storedEventId(write.event.id)),
      });
      await optimisticallyPatchEvent(
        queryClient,
        write.event.id,
        optimisticEventEdit(write.event, request, !!editScope),
      );
      return { write };
    },
    onSuccess: (savedEvent, { editScope, request, onSaved }, { write }) => {
      const outcome = editedEventOutcome(write, editScope, savedEvent, request);
      if (!settleEventWrite(queryClient, write, outcome)) return;
      queryClient.invalidateQueries({
        queryKey: QUERY_KEYS.eventNotifications(storedEventId(write.event.id)),
      });
      // A recurring edit saves the reminders on the row it returns, such as the series every occurrence reads.
      queryClient.invalidateQueries({
        queryKey: QUERY_KEYS.eventNotifications(savedEvent.id),
      });
      const entries = extractRecentContactEntries(
        request.participants,
        userEmail,
      );
      if (entries.length > 0) {
        recordUsage(entries, "calendar");
      }
      toast("Event updated");
      toastOperationWarnings(toast, savedEvent);
      onSaved?.(savedEvent);
    },
    onError: (err: unknown, { editScope, onFailed }, context) => {
      if (!context) return;
      const { write } = context;
      const isGone = !editScope && isEventNotFoundError(err);
      const missing = wasNeverStored(write) ? "never-stored" : isGone ? "deleted" : undefined;
      const outcome = { failed: true, touched: [editScope ? undefined : write.event] };
      if (!settleEventWrite(queryClient, write, outcome)) return;
      onFailed(getErrorMessage(err, "Failed to update event"), missing);
    },
  });
}

export interface DeleteEventWrite {
  event: CalendarEvent;
  scope?: RecurrenceDeleteScope;
  onDeleted?: () => void;
}

export function useDeleteEventMutation() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { mutate: restore } = useRestoreTrashedEvent();

  return useMutation({
    scope: EVENT_WRITES,
    mutationFn: async ({ event: shown, scope }: DeleteEventWrite) => {
      const event = currentEvent(queryClient, shown, scope);
      if (scope) {
        return persistRecurringEventDelete(calendarApiService, { event, scope });
      }
      return (await calendarApiService.deleteEvent(event.id)).trashId ?? null;
    },
    onMutate: async ({ event, scope }) => {
      const write = beginEventWrite(queryClient, event, scope);
      await optimisticallyRemoveEvent(queryClient, write.event.id);
      return { write };
    },
    onSuccess: (trashId, { event, scope, onDeleted }, { write }) => {
      const outcome = { touched: [scope ? undefined : event] };
      if (!settleEventWrite(queryClient, write, outcome)) return;
      onDeleted?.();
      if (!trashId) {
        toast("Event deleted");
        return;
      }
      const target = { trashId, calendarId: event.calendarId };
      toast("Event moved to Trash", "success", {
        action: { label: "Undo", onPress: () => restore(target) },
      });
    },
    onError: (err: unknown, { event, scope }, context) => {
      if (!context) return;
      const outcome = { failed: true, touched: [scope ? undefined : event] };
      if (!settleEventWrite(queryClient, context.write, outcome)) return;
      toast(getErrorMessage(err, "Failed to delete event"), "error");
    },
    onSettled: () => invalidateEventTrash(queryClient),
  });
}

export function useRespondToInvitationMutation(input: {
  eventId: string | undefined;
  onDismiss: () => void;
}) {
  const { eventId, onDismiss } = input;
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async (status: "accepted" | "declined" | "tentative") => {
      if (!eventId) {
        throw new Error("An existing event is required to respond to it.");
      }
      return calendarApiService.respondToInvitation(eventId, status);
    },
    onSuccess: (result, status) => {
      if (eventId) {
        queryClient.invalidateQueries({
          queryKey: QUERY_KEYS.eventDetail(eventId),
        });
      }
      const answered = eventId ? findCachedEvent(queryClient, eventId) : undefined;
      invalidateWrittenEvent(
        queryClient,
        "deleted" in result ? [answered] : [answered, result],
      );
      if ("deleted" in result && result.deleted) {
        toast("Invitation declined");
        onDismiss();
        return;
      }
      toast(
        status === "accepted"
          ? "Invitation accepted"
          : status === "tentative"
            ? "Marked as maybe"
            : "Invitation declined",
      );
    },
    onError: (err: unknown) => {
      toast(getErrorMessage(err, "Failed to respond to invitation"), "error");
    },
  });
}
