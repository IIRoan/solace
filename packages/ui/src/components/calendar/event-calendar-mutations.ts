import { createLogger } from "@workspace/logger";
import {
  clockTimePattern,
  formatInUserTimezone,
  getErrorMessage,
  isApiError,
  isNetworkError,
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

/** A saved drag, with the way back to the old times, or null when a split series has none. */
export type MovedCalendarEvent = { undo: (() => Promise<unknown>) | null };

/** Receives the pre-drag event so the occurrence date is the original one; resolves null when the user cancels the scope prompt. */
export type MoveCalendarEvent = (
  originalEvent: CalendarEvent,
  update: DraggedEventUpdate,
) => Promise<MovedCalendarEvent | null>;

export type DraggedEventVerb = "moved" | "resized";

function toastFailedDrag(error: unknown, verb: DraggedEventVerb) {
  log.error("Failed to update event:", error);
  const action = verb === "resized" ? "resize" : "move";
  const [title, description] = describeEventMutationError(
    error,
    `Failed to ${action} event`,
    `You don't have permission to ${action} this event`,
  );
  toast.error(title, { description, position: "bottom-left" });
}

function undoDraggedEvent(undo: () => Promise<unknown>, verb: DraggedEventVerb) {
  undo().then(
    () =>
      toast.success(verb === "resized" ? "Event length restored" : "Event moved back", {
        position: "bottom-left",
      }),
    (error: unknown) => toastFailedDrag(error, verb),
  );
}

export async function persistDraggedCalendarEvent({
  timezone,
  timeFormat,
  moveEvent,
  originalEvent,
  updatedEvent,
  verb = "moved",
}: {
  timezone: string;
  timeFormat: TimeFormat;
  moveEvent: MoveCalendarEvent;
  originalEvent?: CalendarEvent;
  updatedEvent: CalendarEvent;
  verb?: DraggedEventVerb;
}) {
  const saveMove = async () => {
    const moved = await moveEvent(
      originalEvent ?? updatedEvent,
      buildDraggedEventUpdate(updatedEvent, timezone),
    );
    if (!moved) return;
    const { undo } = moved;
    toast.success(`Event "${updatedEvent.title}" ${verb}`, {
      description: formatInUserTimezone(
        new Date(updatedEvent.start),
        timezone,
        `MMM d, yyyy 'at' ${clockTimePattern(timeFormat)}`,
      ),
      position: "bottom-left",
      ...(undo ? { action: { label: "Undo", onClick: () => undoDraggedEvent(undo, verb) } } : {}),
    });
  };
  await saveMove().catch((error: unknown) => toastFailedDrag(error, verb));
}
