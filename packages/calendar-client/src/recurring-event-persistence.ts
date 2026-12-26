import {
  formatInstantCalendarDayKey,
  isEventNotFoundError,
  isFirstOccurrence,
  isSameRecurrenceRule,
  landsWithSeries,
  RecurrenceEngine,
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

/** What an edit stored; one of all occurrences also tells the rule they had, which its Undo puts back. */
export type SavedRecurringEvent = CalendarEvent & { ruleBefore?: string | null };

export interface EditRecurringEventInput {
  /** The event as it was before the edit, so the original occurrence date is used. */
  event: CalendarEvent;
  scope: RecurrenceEditScope;
  updates: UpdateEventRequest;
  newEventId?: string;
  /** Set when this edit takes an earlier one back: the event as it was before that edit, and what the edit stored. */
  undoes?: { event: CalendarEvent; saved: SavedRecurringEvent };
}

export interface DeleteRecurringEventInput {
  event: CalendarEvent;
  scope: RecurrenceDeleteScope;
}

export async function persistRecurringEventEdit(
  api: RecurringEventApi,
  { event, scope: chosenScope, updates, newEventId, undoes }: EditRecurringEventInput,
): Promise<SavedRecurringEvent> {
  // From its first occurrence on that is the whole series, which keeps its id for whatever refers to it.
  const scope = chosenScope === "this_and_future" && isFirstOccurrence(event) ? "all" : chosenScope;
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
  const { recurrence: sent } = recurringUpdates;
  // Editors send the rule they loaded; left as it was, the stored one counts, which another device can have ended.
  // An occurrence with a row of its own has no rule, and the native form sends that as an empty one.
  const isUnchanged = sent && event.recurrence ? isSameRecurrenceRule(sent, event.recurrence) : !sent && !event.recurrence;
  // The days of a stored rule without a zone can show a day off; the form's own zone settles them for the whole series.
  const settlesZone = scope === "all" && !!sent && !zoneOf(event.recurrence) && !!zoneOf(sent);
  if (isUnchanged && !settlesZone) delete recurringUpdates.recurrence;
  else if (sent) recurringUpdates.recurrence = ruleInFormZone(sent, event.start, updates.timezone);
  const { start, end, ...rest } = recurringUpdates;
  if (scope === "this_only") {
    return api.editRecurringEvent(target.parentEventId, {
      editScope: scope,
      occurrenceDate: target.occurrenceDate,
      updates: recurringUpdates,
      ...(newEventId ? { newEventId } : {}),
    });
  }
  if (scope === "this_and_future") {
    // An earlier try whose answer was lost can have replaced the series; the server then says so for `newEventId`.
    const series = await api.getEvent(target.parentEventId).catch((error: unknown) => {
      if (newEventId && isEventNotFoundError(error)) return event;
      throw error;
    });
    const { detachedEventId } = target;
    const date = detachedEventId ? originalDate(series, detachedEventId) : target.occurrenceDate;
    // An earlier try whose answer was lost ended the series here, and the half must not end with it.
    const repeating = date && endsBefore(series, date) ? event : series;
    // The split-off half begins at this occurrence, so the days its rule names move as far as it does.
    const rule = date
      ? movedRule(repeating, rest.recurrence, {
          from: date,
          to: start ?? new Date(event.start).toISOString(),
          seriesStart: series.start,
          timezone: updates.timezone,
        })
      : {};
    return api.editRecurringEvent(target.parentEventId, {
      editScope: scope,
      occurrenceDate: date ?? target.occurrenceDate,
      ...(detachedEventId ? { detachedEventId } : {}),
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
  const series = await api.getEvent(target.parentEventId);
  const times = shiftRecurringSeriesTimes({
    series,
    // The row itself gets the times as they are, so saving again after a lost answer moves it no further.
    occurrence: isFirstOccurrence(event) ? series : event,
    next: { start, end },
    timezone: updates.timezone ?? series.timezone,
    retimed,
  });
  const rule =
    ruleBefore(series, times.start, undone?.saved.ruleBefore) ??
    movedRule(series, rest.recurrence, {
      from: series.start,
      to: times.start,
      timezone: updates.timezone,
      // An occurrence with a row of its own gets its new times by itself.
      dropped: start && !target.detachedEventId ? { from: event.start, to: start } : undefined,
    });
  const saved = await api.editRecurringEvent(target.parentEventId, {
    editScope: scope,
    updates: { ...rest, ...times, ...rule },
    ...(undone ? { expectedUpdatedAt: undone.expectedUpdatedAt } : {}),
    ...(target.detachedEventId
      ? { movedOccurrence: movedOccurrence(event, { start, end }) }
      : {}),
  });
  return { ...saved, ruleBefore: series.recurrence };
}

/** An occurrence with a row of its own can be on another day; the exception that names the row keeps the original date. Null once the row left this series, as after an earlier try. */
function originalDate(
  series: Pick<CalendarEvent, "recurrenceExceptions">,
  detachedEventId: string,
): string | null {
  const own = series.recurrenceExceptions?.find(({ modifiedEventId }) => modifiedEventId === detachedEventId);
  return own ? new Date(own.exceptionDate).toISOString() : null;
}

function endsBefore({ recurrence }: Pick<CalendarEvent, "recurrence">, date: string): boolean {
  const until = recurrence ? RecurrenceEngine.parseRecurrenceRule(recurrence)?.until : undefined;
  return !!until && until < new Date(date);
}

function zoneOf(recurrence: string | null | undefined): string | undefined {
  return recurrence ? RecurrenceEngine.parseRecurrenceRule(recurrence)?.timezone : undefined;
}

/** A form changes the rule it loaded on the days it shows, so one of an event on the same day in both zones names the days of the form's. */
function ruleInFormZone(rule: string, start: Date | string, timezone: string | undefined): string {
  const zone = zoneOf(rule);
  if (!zone || !timezone || zone === timezone) return rule;
  const [inRule, inForm] = [zone, timezone].map((name) => formatInstantCalendarDayKey(new Date(start), name));
  return inRule === inForm ? JSON.stringify({ ...JSON.parse(rule), timezone }) : rule;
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
  series: Pick<CalendarEvent, "recurrence" | "timezone">,
  chosen: string | undefined,
  { from, to, dropped, seriesStart, timezone }: {
    from: Date | string;
    to?: string;
    dropped?: { from: Date | string; to: string };
    seriesStart?: Date | string;
    timezone?: string;
  },
): { recurrence?: string } {
  if (!to || !series.recurrence) return {};
  if (chosen !== undefined && !isSameRecurrenceRule(chosen, series.recurrence)) return {};
  const rule = chosen ?? series.recurrence;
  // A rule in the zone of its event goes along to the zone this edit gives it, as on the server.
  const followsZone = zoneOf(rule) === series.timezone;
  const recurrence = shiftRecurrenceRule(rule, from, to, seriesStart, followsZone ? timezone : undefined);
  if (recurrence === null || (dropped && !landsWithSeries(rule, to, dropped.from, dropped.to))) {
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
  if (scope === "this_and_future" && target.detachedEventId) {
    const { parentEventId, detachedEventId } = target;
    const date = originalDate(await api.getEvent(parentEventId), detachedEventId);
    if (!date) throw new Error("This event was just changed. Open it again and retry.");
    return (await api.deleteRecurringEvent(parentEventId, scope, date, { detachedEventId })).trashId ?? null;
  }
  const deleted = await api.deleteRecurringEvent(
    target.parentEventId,
    scope,
    scope === "all" ? undefined : target.occurrenceDate,
  );
  return deleted.trashId ?? null;
}
