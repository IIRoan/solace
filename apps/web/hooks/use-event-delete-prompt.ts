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

/** Deletes from outside the editor ask exactly as the editor does: a scope for a series, a confirm otherwise. */
export function useEventDeletePrompt(
  calendarData: Pick<UseCalendarDataReturn, "deleteEvent" | "deleteRecurringEvent">,
) {
  const [target, setTarget] = useState<CalendarEvent | null>(null);
  const [open, setOpen] = useState(false);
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

  const confirmDelete = () => {
    if (!target) return;
    const event = target;
    setOpen(false);
    calendarData.deleteEvent(event.id).then(
      (trashId) => {
        if (trashId) showTrashUndo({ trashId, calendarId: event.calendarId });
        else toast.success(`Event "${event.title}" deleted`);
      },
      (error: unknown) => {
        log.error("Failed to delete event:", error);
        toast.error("Failed to delete event");
      },
    );
  };

  const deleteWithScope = (scope: RecurrenceDeleteScope) => {
    if (!target) return;
    const event = target;
    setOpen(false);
    calendarData.deleteRecurringEvent({ event, scope }).then(
      (trashId) => {
        if (trashId) showTrashUndo({ trashId, calendarId: event.calendarId });
        else toast.success(RECURRING_DELETE_SUCCESS_MESSAGES[scope]);
      },
      (error: unknown) => {
        log.error("Failed to delete recurring event:", error);
        toast.error(
          getErrorMessage(error, RECURRING_DELETE_FAILURE_MESSAGES[scope]),
        );
      },
    );
  };

  const eventTitle = target?.title ?? "";

  return {
    requestDelete,
    confirmPrompt: {
      open: open && (!asksScope || declineScope !== undefined),
      onOpenChange,
      ...(target
        ? getEventDeleteConfirmCopy(target, declineScope)
        : { title: "", description: "", confirmLabel: "" }),
      onConfirm: declineScope ? () => deleteWithScope(declineScope) : confirmDelete,
    },
    scopePrompt: {
      open: open && asksScope && declineScope === undefined,
      onOpenChange,
      action: "delete" as const,
      eventTitle,
      onSelect:
        target && isAttendeeImportedInvitationEvent(target)
          ? setDeclineScope
          : deleteWithScope,
    },
  };
}
