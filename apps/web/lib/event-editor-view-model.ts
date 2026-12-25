import { format } from "date-fns";
import {
  isApiError,
  isNetworkError,
  type RecurrenceDeleteScope,
  type RecurrenceRule,
} from "@workspace/calendar-core";
import type {
  CalendarEvent,
  EventNotification,
} from "@workspace/ui/components/calendar";


export const RECURRING_DELETE_SUCCESS_MESSAGES: Record<RecurrenceDeleteScope, string> =
  {
    this_only: "Event occurrence deleted",
    this_and_future: "This and following events deleted",
    all: "Entire event series deleted",
  };

export const RECURRING_DELETE_FAILURE_MESSAGES: Record<RecurrenceDeleteScope, string> =
  {
    this_only: "Failed to delete event occurrence",
    this_and_future: "Failed to delete following events",
    all: "Failed to delete event series",
  };

/** The toast for a save the API refused or never received. */
export function describeEventSaveError(error: unknown): string {
  if (isNetworkError(error))
    return "Network error - please check your connection and try again";

  // A refusal that names no field is about something else, such as a calendar deleted meanwhile, and says so itself.
  if (isApiError(error) && error.code === "VALIDATION" && !error.details)
    return error.message;

  switch (isApiError(error) ? error.code : undefined) {
    case "DUPLICATE_REMINDERS":
      return "Cannot have multiple notifications for the same time. Please remove duplicate notification times.";
    case "VALIDATION":
      return "Invalid event data - please check all fields";
    case "EVENT_NOT_FOUND":
      return "This event is no longer available.";
    case "FORBIDDEN":
      return "You don't have permission to save this event";
    case "UPSTREAM_SERVICE":
    case "SERVICE_UNAVAILABLE":
    case "INTERNAL":
      return "Server error - please try again later";
    default:
      return "Failed to save event";
  }
}

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

type EventEditorEncryptionPreviewInput = {
  hasActiveEncryptionSession: boolean;
};

export type EventEditorEncryptionPreview =
  | { encryptionState: "plaintext" }
  | { encryptionState: "encrypted" };

export function buildEventEditorEncryptionPreview(
  input: EventEditorEncryptionPreviewInput,
): EventEditorEncryptionPreview {
  if (!input.hasActiveEncryptionSession) {
    return { encryptionState: "plaintext" };
  }

  return { encryptionState: "encrypted" };
}

export function formatReminderMinutes(minutes: number): string {
  if (minutes < 60) {
    return `${minutes} min`;
  }

  if (minutes < 1440) {
    const hours = minutes / 60;
    return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} hour${hours === 1 ? "" : "s"}`;
  }

  if (minutes < 10080) {
    const days = minutes / 1440;
    return `${Number.isInteger(days) ? days : days.toFixed(1)} day${days === 1 ? "" : "s"}`;
  }

  const weeks = minutes / 10080;
  return `${Number.isInteger(weeks) ? weeks : weeks.toFixed(1)} week${weeks === 1 ? "" : "s"}`;
}

export function getEnabledEmailReminderMinutes(
  notifications: Array<
    Pick<EventNotification, "isEnabled" | "minutesBefore" | "notificationType">
  >,
) {
  return notifications
    .flatMap((notification) =>
      notification.isEnabled !== false &&
      notification.notificationType === "email"
        ? [notification.minutesBefore]
        : [],
    )
    .sort((left, right) => left - right);
}

export function getRecurringRuleSummary(rule: RecurrenceRule): string {
  const { frequency, interval, count, until, byWeekDay } = rule;
  let description = "";

  if (interval === 1) {
    description = frequency.charAt(0).toUpperCase() + frequency.slice(1);
  } else {
    description = `Every ${interval} ${
      frequency === "daily"
        ? "days"
        : frequency === "weekly"
          ? "weeks"
          : frequency === "monthly"
            ? "months"
            : "years"
    }`;
  }

  if (frequency === "weekly" && byWeekDay && byWeekDay.length > 0) {
    const dayNames = byWeekDay.map((day) => WEEKDAY_SHORT[day]).join(", ");
    description += ` on ${dayNames}`;
  }

  if (count) {
    description += `, ${count} times`;
  } else if (until) {
    description += `, until ${format(new Date(until), "MMM d, yyyy")}`;
  }

  return description;
}

export function isRecurringEventDeleteCandidate(
  event:
    | Pick<
        CalendarEvent,
        "id" | "isRecurringInstance" | "parentEventId" | "recurrence"
      >
    | null
    | undefined,
) {
  return Boolean(
    event?.recurrence ||
    event?.isRecurringInstance ||
    event?.parentEventId ||
    (event?.id && event.id.includes("_")),
  );
}
