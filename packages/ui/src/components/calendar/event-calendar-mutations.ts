import { createLogger } from "@workspace/logger";
import {
  clockTimePattern,
  formatInUserTimezone,
  getErrorMessage,
  isApiError,
  isNetworkError,
  resolveRecurringEventTarget,
  type TimeFormat,
} from "@workspace/calendar-core";
import { toast } from "@workspace/ui/lib/toast";

import type { CalendarEvent } from "./types";

const log = createLogger("event-calendar");

function describeEventMutationError(
  error: unknown,
  fallback: string,
  permissionMessage: string,
): [title: string, description: string] {
  const message = getErrorMessage(error, fallback);
  if (isNetworkError(error) || !navigator.onLine)
    return ["Network error", "Check your connection and try again"];
  if (!isApiError(error)) return [fallback, message];

  switch (error.code) {
    case "UNAUTHORIZED":
      return ["Authentication required", "Sign in again to continue"];
    case "FORBIDDEN":
      return ["Permission denied", permissionMessage];
    case "EVENT_NOT_FOUND":
      return ["Event not found", "This event is no longer available."];
    case "VALIDATION": {
      const issues = error.details?.issues?.map((issue) => issue.message);
      return ["Validation error", issues?.join(", ") || message];
    }
    default:
      return [fallback, message];
  }
}

/** Omitting content keeps the stored ciphertext instead of re-encrypting a placeholder title. */
export function buildDraggedEventUpdate(
  event: Pick<CalendarEvent, "start" | "end" | "allDay">,
  timezone: string,
) {
  return {
    start: event.start.toISOString(),
    end: event.end.toISOString(),
    allDay: event.allDay,
    timezone,
  };
}

export type DraggedEventUpdate = ReturnType<typeof buildDraggedEventUpdate>;

/** Receives the pre-drag event so the occurrence date is the original one; resolves false when the user cancels the scope prompt. */
export type MoveRecurringCalendarEvent = (
  originalEvent: CalendarEvent,
  update: DraggedEventUpdate,
) => Promise<boolean>;

export type DraggedEventVerb = "moved" | "resized";

export async function persistDraggedCalendarEvent({
  timezone,
  timeFormat,
  updateEvent,
  moveRecurringEvent,
  originalEvent,
  updatedEvent,
  verb = "moved",
}: {
  timezone: string;
  timeFormat: TimeFormat;
  updateEvent: (id: string, event: DraggedEventUpdate) => Promise<unknown>;
  moveRecurringEvent?: MoveRecurringCalendarEvent;
  originalEvent?: CalendarEvent;
  updatedEvent: CalendarEvent;
  verb?: DraggedEventVerb;
}) {
  try {
    const update = buildDraggedEventUpdate(updatedEvent, timezone);
    const sourceEvent = originalEvent ?? updatedEvent;
    if (moveRecurringEvent && resolveRecurringEventTarget(sourceEvent)) {
      const moved = await moveRecurringEvent(sourceEvent, update);
      if (!moved) return;
    } else {
      await updateEvent(updatedEvent.id, update);
    }

    toast.success(`Event "${updatedEvent.title}" ${verb}`, {
      description: formatInUserTimezone(
        new Date(updatedEvent.start),
        timezone,
        `MMM d, yyyy 'at' ${clockTimePattern(timeFormat)}`,
      ),
      position: "bottom-left",
    });
  } catch (error: unknown) {
    log.error("Failed to update event:", error);
    const action = verb === "resized" ? "resize" : "move";
    const [title, description] = describeEventMutationError(
      error,
      `Failed to ${action} event`,
      `You don't have permission to ${action} this event`,
    );
    toast.error(title, { description, position: "bottom-left" });
  }
}
