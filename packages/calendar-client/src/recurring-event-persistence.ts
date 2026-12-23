import {
  isSameRecurrenceRule,
  resolveRecurringEventTarget,
  shiftRecurrenceRule,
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

  const recurringUpdates = toRecurringEventUpdates(updates);
  if (scope !== "all") {
    return api.editRecurringEvent(target.parentEventId, {
      editScope: scope,
      occurrenceDate: target.occurrenceDate,
      updates: recurringUpdates,
      ...(newEventId ? { newEventId } : {}),
    });
  }

  const { start, end, ...rest } = recurringUpdates;
  if (!start && !end) {
    return api.editRecurringEvent(target.parentEventId, {
      editScope: scope,
      updates: rest,
    });
  }
  const series =
    target.parentEventId === event.id
      ? event
      : await api.getEvent(target.parentEventId);
  const times = shiftRecurringSeriesTimes({
    series,
    occurrence: event,
    next: { start, end },
    timezone: updates.timezone ?? series.timezone,
  });
  return api.editRecurringEvent(target.parentEventId, {
    editScope: scope,
    updates: { ...rest, ...times, ...movedRule(series, rest.recurrence, times.start) },
    ...(target.detachedEventId
      ? { movedOccurrence: movedOccurrence(event, { start, end }) }
      : {}),
  });
}

/** A rule that names its weekday or date would leave the series behind on the old one; a rule chosen in this edit stays as chosen. */
function movedRule(
  series: CalendarEvent,
  chosen: string | undefined,
  start: string | undefined,
): { recurrence?: string } {
  if (!start || !series.recurrence) return {};
  if (chosen !== undefined && !isSameRecurrenceRule(chosen, series.recurrence)) return {};
  const recurrence = shiftRecurrenceRule(series.recurrence, series.start, start);
  return recurrence === series.recurrence ? {} : { recurrence };
}

/** An occurrence changed on its own is no part of the series row, so its new times are sent beside the series'. */
function movedOccurrence(
  event: CalendarEvent,
  next: { start?: string; end?: string },
) {
  return {
    eventId: event.id,
    start: next.start ?? new Date(event.start).toISOString(),
    end: next.end ?? new Date(event.end).toISOString(),
  };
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
