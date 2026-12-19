import { createLogger } from "@workspace/logger";
import {
  clockTimePattern,
  formatInUserTimezone,
  resolveRecurringEventTarget,
  type TimeFormat,
} from "@workspace/calendar-core";
import { toast } from "@workspace/ui/lib/toast";

import type { CalendarEvent } from "./types";

const log = createLogger("event-calendar");

type EventMutationError = {
  details?: { message?: string }[];
  error?: string;
  message?: string;
  statusCode?: number;
};

function describeNetworkOrStatusError(
  error: EventMutationError,
  fallback: string,
) {
  return error?.message || fallback;
}

export function toastEventMutationError(
  error: EventMutationError,
  fallback: string,
  permissionMessage: string,
) {
  const errorMessage = describeNetworkOrStatusError(error, fallback);
  const isNetworkError =
    error?.error === "Network Error" ||
    error?.statusCode === 0 ||
    !navigator.onLine;

  if (isNetworkError) {
    toast.error("Network error", {
      description: "Check your connection and try again",
      position: "bottom-left",
    });
    return;
  }

  if (error?.statusCode === 401) {
    toast.error("Authentication required", {
      description: "Sign in again to continue",
      position: "bottom-left",
    });
    return;
  }

  if (error?.statusCode === 403) {
    toast.error("Permission denied", {
      description: permissionMessage,
      position: "bottom-left",
    });
    return;
  }

  if (error?.details && error.details.length > 0) {
    toast.error("Validation error", {
      description: error.details.map((detail) => detail.message).join(", "),
      position: "bottom-left",
    });
    return;
  }

  if (error?.statusCode === 404) {
    toast.error("Event not found", {
      description: "This event is no longer available.",
      position: "bottom-left",
    });
    return;
  }

  if (error?.statusCode === 400) {
    toast.error("Invalid request", {
      description: errorMessage,
      position: "bottom-left",
    });
    return;
  }

  toast.error(fallback, {
    description: errorMessage,
    position: "bottom-left",
  });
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
  updateEvent: (id: string, event: unknown) => Promise<unknown>;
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
    toastEventMutationError(
      error as EventMutationError,
      `Failed to ${action} event`,
      `You don't have permission to ${action} this event`,
    );
  }
}
