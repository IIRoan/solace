import { useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  getErrorMessage,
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
import type { EventFormSubmission } from "../components/event/EventForm";
import {
  persistEventReminderNotifications,
  type ReminderTitleEncryptor,
} from "../lib/event-reminder-notifications";
import {
  buildOptimisticEvent,
  commitOptimisticEvent,
  findCachedEvent,
  generateOptimisticId,
  invalidateEventRanges,
  invalidateWrittenEvent,
  optimisticallyInsertEvent,
  optimisticallyRemoveEvent,
  rollbackFromSnapshot,
  type CacheSnapshot,
} from "../lib/optimistic-events";
import { useRestoreTrashedEvent } from "./use-event-trash";

export function useCreateEventMutation(input: {
  userId: string | undefined;
  userEmail: string | undefined;
  encryptReminderTitle: ReminderTitleEncryptor;
  recordUsage: (
    entries: RecentContactUsageInput[],
    context: RecentContactContext,
  ) => void;
  onDismiss: () => void;
  onServerErrors: (errors: string[]) => void;
  onSaved?: (event: CalendarEvent) => void;
  /** The id the new event takes, when its opener needs to know it ahead. */
  newEventId?: string;
}) {
  const {
    userId,
    userEmail,
    encryptReminderTitle,
    recordUsage,
    onDismiss,
    onServerErrors,
    onSaved,
    newEventId,
  } = input;
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const snapshotRef = useRef<CacheSnapshot>([]);

  return useMutation({
    mutationFn: ({ request }: EventFormSubmission) =>
      calendarApiService.createEvent(request, newEventId),
    onMutate: async ({ request }: EventFormSubmission) => {
      const tempId = generateOptimisticId();
      const optimisticEvent = buildOptimisticEvent(
        request,
        userId ?? "",
        tempId,
      );
      snapshotRef.current = await optimisticallyInsertEvent(
        queryClient,
        optimisticEvent,
      );
      onServerErrors([]);
      onDismiss();
      return { tempId };
    },
    onSuccess: (savedEvent, { request, reminders }, context) => {
      commitOptimisticEvent(queryClient, context.tempId, savedEvent);
      // repo-rules-allow async-promise-handling: invalidateEventRanges returns invalidateQueries, which never rejects.
      void invalidateEventRanges(queryClient, savedEvent);
      // Reminders are a separate round trip that never throws, so they stay off the timeline's critical path.
      // repo-rules-allow async-promise-handling: persistEventReminderNotifications catches internally, so this chain never rejects.
      void persistEventReminderNotifications(
        savedEvent.id,
        request.title,
        reminders,
        encryptReminderTitle,
      ).then(() =>
        queryClient.invalidateQueries({
          queryKey: QUERY_KEYS.eventNotifications(savedEvent.id),
        }),
      );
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
    onError: (err: unknown) => {
      rollbackFromSnapshot(queryClient, snapshotRef.current);
      toast(getErrorMessage(err, "Failed to create event"), "error");
    },
  });
}

export function useUpdateEventMutation(input: {
  event: CalendarEvent | undefined;
  editScope: RecurrenceEditScope | undefined;
  userEmail: string | undefined;
  encryptReminderTitle: ReminderTitleEncryptor;
  recordUsage: (
    entries: RecentContactUsageInput[],
    context: RecentContactContext,
  ) => void;
  onDismiss: () => void;
  onServerErrors: (errors: string[]) => void;
  onSaved?: (event: CalendarEvent) => void;
}) {
  const {
    event,
    editScope,
    userEmail,
    encryptReminderTitle,
    recordUsage,
    onDismiss,
    onServerErrors,
    onSaved,
  } = input;
  const eventId = event?.id;
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async ({ request, reminders }: EventFormSubmission) => {
      if (!event) {
        throw new Error("An existing event is required to update it.");
      }
      const saved = editScope
        ? await persistRecurringEventEdit(calendarApiService, {
            event,
            scope: editScope,
            updates: request,
          })
        : await calendarApiService.updateEvent(event.id, request);
      await persistEventReminderNotifications(
        saved.id,
        request.title,
        reminders,
        encryptReminderTitle,
      );
      return saved;
    },
    onMutate: () => ({ previous: event }),
    onSuccess: (savedEvent, { request }, { previous }) => {
      // A scoped edit rewrites a series, which can change any range.
      invalidateWrittenEvent(queryClient, [
        editScope ? undefined : previous,
        savedEvent,
      ]);
      if (eventId) {
        queryClient.invalidateQueries({
          queryKey: QUERY_KEYS.eventDetail(eventId),
        });
        queryClient.invalidateQueries({
          queryKey: QUERY_KEYS.eventNotifications(storedEventId(eventId)),
        });
      }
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
      onServerErrors([]);
      toast("Event updated");
      toastOperationWarnings(toast, savedEvent);
      onSaved?.(savedEvent);
      onDismiss();
    },
    onError: (err: unknown) => {
      onServerErrors([getErrorMessage(err, "Failed to update event")]);
    },
  });
}

export function useDeleteEventMutation(input: {
  event: CalendarEvent | undefined;
  onDismiss: () => void;
  onDeleted?: () => void;
}) {
  const { event, onDismiss, onDeleted } = input;
  const eventId = event?.id;
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { mutate: restore } = useRestoreTrashedEvent();
  const snapshotRef = useRef<CacheSnapshot>([]);

  return useMutation({
    mutationFn: async ({ scope }: { scope?: RecurrenceDeleteScope }) => {
      if (!event) {
        throw new Error("An existing event is required to delete it.");
      }
      if (scope) {
        return persistRecurringEventDelete(calendarApiService, { event, scope });
      }
      return (await calendarApiService.deleteEvent(event.id)).trashId ?? null;
    },
    onMutate: async () => {
      if (eventId) {
        snapshotRef.current = await optimisticallyRemoveEvent(
          queryClient,
          eventId,
        );
        onDismiss();
      }
      return { removed: event };
    },
    onSuccess: (trashId, { scope }, { removed }) => {
      onDeleted?.();
      // A scoped delete rewrites a series, which can change any range.
      invalidateWrittenEvent(queryClient, [scope ? undefined : removed]);
      if (eventId) {
        queryClient.invalidateQueries({
          queryKey: QUERY_KEYS.eventDetail(eventId),
        });
      }
      if (!trashId || !event) {
        toast("Event deleted");
        return;
      }
      const target = { trashId, calendarId: event.calendarId };
      toast("Event moved to Trash", "success", {
        action: { label: "Undo", onPress: () => restore(target) },
      });
    },
    onError: (err: unknown) => {
      rollbackFromSnapshot(queryClient, snapshotRef.current);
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
