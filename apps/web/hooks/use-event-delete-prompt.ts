"use client";

import { useState } from "react";
import { createLogger } from "@workspace/logger";
import {
  getErrorMessage,
  getEventDeleteConfirmCopy,
  isAttendeeImportedInvitationEvent,
  isCancelledCalendarEvent,
  type RecurrenceDeleteScope,
} from "@workspace/calendar-core";
import type { CalendarEvent } from "@workspace/ui/components/calendar";
import { toast } from "@workspace/ui/lib/toast";

import {
  isRecurringEventDeleteCandidate,
  RECURRING_DELETE_FAILURE_MESSAGES,
  RECURRING_DELETE_SUCCESS_MESSAGES,
} from "@/lib/event-editor-view-model";
import type { UseCalendarDataReturn } from "./use-calendar-data";
import { useEventTrashUndo } from "./use-event-trash";

const log = createLogger("event-delete-prompt");

/** Asks before every delete, in the editor and outside it: a scope for a series, a confirm otherwise. */
export function useEventDeletePrompt(
  calendarData: Pick<UseCalendarDataReturn, "deleteEvent" | "deleteRecurringEvent">,
  onDeleted?: (event: CalendarEvent) => void,
) {
  const [target, setTarget] = useState<CalendarEvent | null>(null);
  const [open, setOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // Deleting dates of an invitation can decline it, which mails the organizer, so the chosen scope is confirmed.
  const [declineScope, setDeclineScope] = useState<RecurrenceDeleteScope>();
  const showTrashUndo = useEventTrashUndo();
  const asksScope =
    target !== null &&
    !isCancelledCalendarEvent(target) &&
    isRecurringEventDeleteCandidate(target);

  const requestDelete = (event: CalendarEvent) => {
    setTarget(event);
    setDeclineScope(undefined);
    setOpen(true);
  };

  const onOpenChange = (next: boolean) => {
    if (!next) setOpen(false);
  };

  const deleteTarget = (scope?: RecurrenceDeleteScope) => {
    if (!target) return;
    const event = target;
    setOpen(false);
    setDeletingId(event.id);
    const deletion = scope
      ? calendarData.deleteRecurringEvent({ event, scope })
      : calendarData.deleteEvent(event.id);
    deletion
      .then(
        (trashId) => {
          if (trashId) showTrashUndo({ trashId, calendarId: event.calendarId });
          else
            toast.success(
              scope ? RECURRING_DELETE_SUCCESS_MESSAGES[scope] : `Event "${event.title}" deleted`,
            );
          onDeleted?.(event);
        },
        (error: unknown) => {
          log.error("Failed to delete event:", error);
          toast.error(
            scope
              ? getErrorMessage(error, RECURRING_DELETE_FAILURE_MESSAGES[scope])
              : "Failed to delete event",
          );
        },
      )
      .finally(() => setDeletingId(null));
  };

  const eventTitle = target?.title ?? "";

  return {
    requestDelete,
    deletingId,
    confirmPrompt: {
      open: open && (!asksScope || declineScope !== undefined),
      onOpenChange,
      ...(target
        ? getEventDeleteConfirmCopy(target, declineScope)
        : { title: "", description: "", confirmLabel: "" }),
      onConfirm: () => deleteTarget(declineScope),
    },
    scopePrompt: {
      open: open && asksScope && declineScope === undefined,
      onOpenChange,
      action: "delete" as const,
      eventTitle,
      onSelect:
        target && isAttendeeImportedInvitationEvent(target)
          ? setDeclineScope
          : deleteTarget,
    },
  };
}
