import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  getErrorMessage,
  getOperationWarnings,
  getReminderMinutes,
  isApiError,
  isEventNotFoundError,
  storedEventId,
  type CalendarEvent,
  type RecentContactContext,
  type RecentContactUsageInput,
  type RecurrenceDeleteScope,
  type RecurrenceEditScope,
  type WithOperationWarnings,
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
  /** Another device can make its own event under this id, as for a planned date of a list. */
  sharedId?: boolean;
}

export interface UpdateEventWrite extends EventWrite {
  event: CalendarEvent;
  editScope?: RecurrenceEditScope;
  /** The id a detached occurrence or split-off half takes, kept over retries. */
  newEventId?: string;
  /** The reminders the form opened with because the saved ones could not be read. */
  unreadReminders?: number[];
}

interface EventSaveContext {
  userEmail: string | undefined;
  encryptReminderTitle: ReminderTitleEncryptor;
  recordUsage: (
    entries: RecentContactUsageInput[],
    context: RecentContactContext,
  ) => void;
}

/** Ids under which the calendar can hold an event another device made. */
const sharedIds = new Set<string>();

/** Only this device knows the id of a new event, so a conflict means an earlier try was stored; a shared id can be another device's event. */
async function createOrFinishEvent({ request, eventId, sharedId }: CreateEventWrite) {
  if (sharedId) sharedIds.add(eventId);
  return calendarApiService.createEvent(request, eventId).catch((error: unknown) => {
    if (!isApiError(error) || error.statusCode !== 409) throw error;
    if (sharedIds.has(eventId)) {
      throw new Error("This date already has an event in your calendar. Open the date in Lists to change it.");
    }
    // Everyone on a new event was put there on this device; the server mails only guests it did not have yet.
    const participants = request.participants?.map((guest) => ({ ...guest, invite: true as const }));
    return calendarApiService.updateEvent(eventId, { ...request, ...(participants ? { participants } : {}) });
  });
}

/** Saves an event's reminders beside it; the event then says so when they were not saved. */
async function saveReminders(
  saved: CalendarEvent,
  title: string | undefined,
  reminders: number[],
  encryptTitle: ReminderTitleEncryptor,
): Promise<WithOperationWarnings<CalendarEvent>> {
  if (await persistEventReminderNotifications(saved.id, title, reminders, encryptTitle)) return saved;
  const warning = { code: "reminder_schedule_failed", message: "Saved without its reminders. Open the event to add them again." };
  return { ...saved, warnings: [...getOperationWarnings(saved), warning] };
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
      return saveReminders(saved, write.request.title, write.reminders, encryptReminderTitle);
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
    onError: (err: unknown, { eventId, onFailed }, context) => {
      if (!context) return;
      // The server can have stored it before the answer was lost, so what is on screen is read again.
      const outcome = { failed: true, foreign: sharedIds.has(eventId), touched: [context.write.event] };
      if (!settleEventWrite(queryClient, context.write, outcome)) return;
      onFailed(getErrorMessage(err, "Failed to create event"), "never-stored");
    },
  });
}

/** Reminders that were never read and not changed are read again, so the ones not shown are kept; null when that fails too. */
async function remindersToSave({ event, reminders, unreadReminders }: UpdateEventWrite): Promise<number[] | null> {
  if (unreadReminders?.join() !== reminders.join()) return reminders;
  return calendarApiService.getEventNotifications(event.id).then(
    (response) => getReminderMinutes(response.data?.notifications ?? [], event.reminder),
    () => null,
  );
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
    mutationFn: async (write: UpdateEventWrite) => {
      const { event: shown, editScope, newEventId, request } = write;
      const event = currentEvent(queryClient, shown, editScope);
      const saved = editScope
        ? await persistRecurringEventEdit(calendarApiService, {
            event,
            scope: editScope,
            updates: request,
            newEventId,
          })
        : await calendarApiService.updateEvent(event.id, request);
      const reminders = await remindersToSave(write);
      return reminders ? saveReminders(saved, request.title, reminders, encryptReminderTitle) : saved;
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
      // The list date that hears of this clears its day, which would delete a restored event again.
      if (onDeleted) {
        toast("Event moved to Trash");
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
