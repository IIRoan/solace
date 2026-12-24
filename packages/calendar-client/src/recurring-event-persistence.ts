import {
  isSameRecurrenceRule,
  landsWithSeries,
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
  /** Set when this edit takes an earlier one back: the event as it was before that edit, and what the edit stored. */
  undoes?: { event: CalendarEvent; saved: CalendarEvent };
}

export interface DeleteRecurringEventInput {
  event: CalendarEvent;
  scope: RecurrenceDeleteScope;
}

export async function persistRecurringEventEdit(
  api: RecurringEventApi,
  { event, scope, updates, newEventId, undoes }: EditRecurringEventInput,
): Promise<CalendarEvent> {
  const undone = undoes && {
    ...undoes,
    target: resolveRecurringEventTarget(undoes.event),
    expectedUpdatedAt: new Date(undoes.saved.updatedAt).toISOString(),
  };
  if (scope === "this_only" && undone?.target && !undone.target.detachedEventId) {
    // Moving its own row back would leave it out of every later change to the series.
    await api.deleteRecurringEvent(undone.target.parentEventId, scope, undone.target.occurrenceDate, {
      detachedEventId: undone.saved.id,
      expectedUpdatedAt: undone.expectedUpdatedAt,
    });
    return undone.event;
  }
  const target = resolveRecurringEventTarget(event);
  if (!target) return api.updateEvent(event.id, updates);
  if (scope === "this_only" && target.detachedEventId) {
    return api.updateEvent(target.detachedEventId, updates);
  }

  const recurringUpdates = toRecurringEventUpdates(updates);
  const { start, end, ...rest } = recurringUpdates;
  if (scope !== "all") {
    // The split-off half begins at this occurrence, so the days its rule names move as far as it does.
    const rule =
      scope === "this_and_future" && start && !target.detachedEventId
        ? movedRule(event, rest.recurrence, { from: event.start, to: start })
        : {};
    return api.editRecurringEvent(target.parentEventId, {
      editScope: scope,
      occurrenceDate: target.occurrenceDate,
      updates: { ...recurringUpdates, ...rule },
      ...(newEventId ? { newEventId } : {}),
    });
  }

  // The occurrence was made all-day, or no longer is, on its own; the series follows only when this edit says so.
  const retimed = rest.allDay !== undefined && rest.allDay !== event.allDay;
  if (target.detachedEventId && !retimed) delete rest.allDay;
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
    retimed,
  });
  const rule =
    ruleBefore(series, times.start, undone?.event.recurrence) ??
    movedRule(series, rest.recurrence, {
      from: series.start,
      to: times.start,
      // An occurrence with a row of its own gets its new times by itself.
      dropped: start && !target.detachedEventId ? { from: event.start, to: start } : undefined,
    });
  return api.editRecurringEvent(target.parentEventId, {
    editScope: scope,
    updates: { ...rest, ...times, ...rule },
    ...(undone ? { expectedUpdatedAt: undone.expectedUpdatedAt } : {}),
    ...(target.detachedEventId
      ? { movedOccurrence: movedOccurrence(event, { start, end }) }
      : {}),
  });
}

const DAYS_CANNOT_FOLLOW =
  "The days this event repeats on can't all move that way. Open the event and choose its new days instead.";

/** The rule an Undo puts back, when it is the one the move started from: moving the days again can end on others in a shorter month. */
function ruleBefore(
  series: Pick<CalendarEvent, "start" | "recurrence">,
  start: string | undefined,
  recurrence: string | null | undefined,
): { recurrence: string } | null {
  if (!start || !recurrence) return null;
  return shiftRecurrenceRule(recurrence, start, series.start) === series.recurrence ? { recurrence } : null;
}

/** A rule that names its weekday or date would leave the series behind on the old one; a rule chosen in this edit stays as chosen. */
function movedRule(
  series: Pick<CalendarEvent, "recurrence">,
  chosen: string | undefined,
  { from, to, dropped }: { from: Date | string; to?: string; dropped?: { from: Date | string; to: string } },
): { recurrence?: string } {
  if (!to || !series.recurrence) return {};
  if (chosen !== undefined && !isSameRecurrenceRule(chosen, series.recurrence)) return {};
  const recurrence = shiftRecurrenceRule(series.recurrence, from, to);
  if (recurrence === null || (dropped && !landsWithSeries(series.recurrence, to, dropped.from, dropped.to))) {
    throw new Error(DAYS_CANNOT_FOLLOW);
  }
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
