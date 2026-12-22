import {
  resolveRecurringEventTarget,
  shiftRecurringSeriesTimes,
  toRecurringEventUpdates,
  type CalendarEvent,
  type RecurrenceDeleteScope,
  type RecurrenceEditScope,
  type UpdateEventRequest,
} from "@workspace/calendar-core";
import type { CalendarApiService } from "./calendar-api-service";

type RecurringEventApi = Pick<
  CalendarApiService,
  "deleteEvent" | "deleteRecurringEvent" | "editRecurringEvent" | "getEvent" | "updateEvent"
>;

export interface EditRecurringEventInput {
  /** The event as it was before the edit, so the original occurrence date is used. */
  event: CalendarEvent;
  scope: RecurrenceEditScope;
  updates: UpdateEventRequest;
  newEventId?: string;
}

export interface DeleteRecurringEventInput {
  event: CalendarEvent;
  scope: RecurrenceDeleteScope;
}

export async function persistRecurringEventEdit(
  api: RecurringEventApi,
  { event, scope, updates, newEventId }: EditRecurringEventInput,
): Promise<CalendarEvent> {
  const target = resolveRecurringEventTarget(event);
  if (!target) return api.updateEvent(event.id, updates);
  if (scope === "this_only" && target.detachedEventId) {
    return api.updateEvent(target.detachedEventId, updates);
  }

  let recurringUpdates = toRecurringEventUpdates(updates);
  if (scope === "all" && (recurringUpdates.start || recurringUpdates.end)) {
    const series =
      target.parentEventId === event.id
        ? event
        : await api.getEvent(target.parentEventId);
    const { start, end, ...rest } = recurringUpdates;
    recurringUpdates = {
      ...rest,
      ...shiftRecurringSeriesTimes({
        series,
        occurrence: event,
        next: { start, end },
        timezone: updates.timezone ?? series.timezone,
      }),
    };
  }

  return api.editRecurringEvent(target.parentEventId, {
    editScope: scope,
    occurrenceDate: scope === "all" ? undefined : target.occurrenceDate,
    updates: recurringUpdates,
    ...(newEventId && scope !== "all" ? { newEventId } : {}),
  });
}

/** Resolves to the trash entry that can undo the delete, or null when it was permanent (one occurrence or the rest of a series). */
export async function persistRecurringEventDelete(
  api: RecurringEventApi,
  { event, scope }: DeleteRecurringEventInput,
): Promise<string | null> {
  const target = resolveRecurringEventTarget(event);
  if (!target) {
    return (await api.deleteEvent(event.id)).trashId ?? null;
  }
  if (scope === "this_only" && target.detachedEventId) {
    return (await api.deleteEvent(target.detachedEventId)).trashId ?? null;
  }
  const deleted = await api.deleteRecurringEvent(
    target.parentEventId,
    scope,
    scope === "all" ? undefined : target.occurrenceDate,
  );
  return deleted.trashId ?? null;
}
