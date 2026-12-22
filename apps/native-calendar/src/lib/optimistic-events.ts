import type { QueryClient, QueryKey } from "@tanstack/react-query";
import {
  resolveRecurringEventTarget,
  type CalendarEvent,
  type EventsResponse,
  type CreateEventRequest,
} from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";

const OPTIMISTIC_ID_PREFIX = "__optimistic__";

/** Generate a temporary client-side ID so we can remove the event on rollback. */
export function generateOptimisticId(): string {
  return `${OPTIMISTIC_ID_PREFIX}${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

export function isOptimisticId(id: string): boolean {
  return id.startsWith(OPTIMISTIC_ID_PREFIX);
}

/** A new event or an edit shown before the server has it; a new one already carries its own id, so later changes to it still find it. */
type UnsavedEvent = CalendarEvent & { unsaved: true };

export function isUnsavedEvent(event: object): boolean {
  return "unsaved" in event;
}

/** Shows a change in a loaded range, which still counts as read when the server last answered. */
function showInRange(queryClient: QueryClient, queryKey: QueryKey, data: EventsResponse): void {
  queryClient.setQueryData(queryKey, data, {
    updatedAt: queryClient.getQueryState(queryKey)?.dataUpdatedAt,
  });
}

/** The copy in the range read last; an older month can still hold the event from before it changed elsewhere. */
function newestCachedCopy(queryClient: QueryClient, eventId: string) {
  let newest: { event: CalendarEvent; current: boolean; readAt: number } | undefined;
  for (const { state } of queryClient.getQueryCache().findAll({ queryKey: QUERY_KEYS.eventsRoot() })) {
    // Why: every query under the events root holds a range response.
    const data = state.data as EventsResponse | undefined;
    const event = data?.events.find(({ id }) => id === eventId);
    if (event && (!newest || state.dataUpdatedAt > newest.readAt)) {
      newest = { event, current: !state.isInvalidated, readAt: state.dataUpdatedAt };
    }
  }
  return newest;
}

/** Recurring instances and synced events come from list payloads, so the sheet can open even when `/api/events/:id` cannot load that row. */
export function findCachedEvent(
  queryClient: QueryClient,
  eventId: string,
): CalendarEvent | undefined {
  return newestCachedCopy(queryClient, eventId)?.event;
}

/** True when the server listed this id since its last change, so it names a stored event. */
export function isListedEvent(queryClient: QueryClient, eventId: string): boolean {
  const copy = newestCachedCopy(queryClient, eventId);
  return !!copy?.current && !isUnsavedEvent(copy.event);
}

/** Whether the ranges read since `time` still list an event; undefined when none of them covers its day. */
export function isListedSince(
  queryClient: QueryClient,
  event: CalendarEvent,
  eventId: string,
  time: number,
): boolean | undefined {
  const copy = newestCachedCopy(queryClient, eventId);
  if (copy) return copy.readAt >= time;
  const covered = queryClient
    .getQueryCache()
    .findAll({ queryKey: QUERY_KEYS.eventsRoot() })
    .some(({ queryKey, state }) => {
      const range = parseEventsQueryRange(queryKey);
      return !!range && state.dataUpdatedAt >= time && eventOverlapsRange(event, range.start, range.end);
    });
  return covered ? false : undefined;
}

export function buildOptimisticEvent(
  data: CreateEventRequest,
  userId: string,
  eventId: string,
): UnsavedEvent {
  const now = new Date();
  return {
    unsaved: true,
    id: eventId,
    title: data.title,
    description: data.description ?? null,
    start: new Date(data.start),
    end: new Date(data.end),
    timezone: data.timezone ?? null,
    allDay: data.allDay ?? false,
    location: data.location ?? null,
    color: data.color ?? null,
    calendarId: data.calendarId,
    categoryId: data.categoryId ?? null,
    userId,
    reminder: data.reminder ?? null,
    recurrence: data.recurrence ?? null,
    parentEventId: null,
    isRecurringInstance: false,
    createdAt: now,
    updatedAt: now,
  };
}

type EventPatch = Partial<CalendarEvent> & Pick<CalendarEvent, "start" | "end">;

/** What an edit changes on a saved event right away; one occurrence keeps the series' own rule until the server answers. */
export function optimisticEventEdit(
  event: CalendarEvent,
  request: CreateEventRequest,
  scoped: boolean,
): EventPatch {
  const { title, description, start, end, timezone, allDay, location, color, calendarId, categoryId, reminder, recurrence } =
    buildOptimisticEvent(request, event.userId, event.id);
  return {
    title,
    description,
    start,
    end,
    timezone,
    allDay,
    location,
    color: color ?? event.color,
    calendarId,
    categoryId,
    reminder,
    ...(scoped ? {} : { recurrence }),
  };
}

function eventOverlapsRange(
  event: Pick<CalendarEvent, "start" | "end">,
  rangeStart: Date,
  rangeEnd: Date,
): boolean {
  // Server payloads carry ISO strings despite the Date typing.
  return (
    new Date(event.start).getTime() < rangeEnd.getTime() &&
    new Date(event.end).getTime() > rangeStart.getTime()
  );
}

/** Cancelling a first load reverts it to empty with nothing to restart it, so only loaded ranges are cancelled. */
function cancelLoadedEventQueries(
  queryClient: QueryClient,
  eventId?: string,
  destination?: Pick<CalendarEvent, "start" | "end">,
): Promise<void> {
  return queryClient.cancelQueries({
    queryKey: QUERY_KEYS.eventsRoot(),
    predicate: (query) => {
      if (query.state.data === undefined) return false;
      if (!eventId) return true;
      const data = queryClient.getQueryData<EventsResponse>(query.queryKey);
      if (data?.events.some((event) => event.id === eventId)) return true;
      const range = parseEventsQueryRange(query.queryKey);
      return !!destination && !!range && eventOverlapsRange(destination, range.start, range.end);
    },
  });
}

export function parseEventsQueryRange(
  queryKey: readonly unknown[],
): { start: Date; end: Date } | null {
  const [, startISO, endISO] = queryKey as [string, string, string];
  if (!startISO || !endISO) {
    return null;
  }

  const start = new Date(startISO);
  const end = new Date(endISO);
  if (isNaN(start.getTime()) || isNaN(end.getTime())) {
    return null;
  }

  return { start, end };
}

export async function optimisticallyInsertEvent(
  queryClient: QueryClient,
  event: CalendarEvent,
): Promise<void> {
  await cancelLoadedEventQueries(queryClient);

  const allEventQueries = queryClient.getQueriesData<EventsResponse>({
    queryKey: QUERY_KEYS.eventsRoot(),
  });

  for (const [queryKey, data] of allEventQueries) {
    const range = parseEventsQueryRange(queryKey);
    if (!data || !range || !eventOverlapsRange(event, range.start, range.end)) continue;

    showInRange(queryClient, queryKey, {
      ...data,
      events: [event, ...data.events.filter(({ id }) => id !== event.id)],
    });
  }
}

export async function optimisticallyRemoveEvent(
  queryClient: QueryClient,
  eventId: string,
): Promise<void> {
  await cancelLoadedEventQueries(queryClient, eventId);
  dropCachedEvent(queryClient, eventId);
}

/** Takes one event out of every range, leaving other unsaved changes in place. */
export function dropCachedEvent(queryClient: QueryClient, eventId: string): void {
  const allEventQueries = queryClient.getQueriesData<EventsResponse>({
    queryKey: QUERY_KEYS.eventsRoot(),
  });

  for (const [queryKey, data] of allEventQueries) {
    if (!data?.events.some((event) => event.id === eventId)) continue;
    showInRange(queryClient, queryKey, {
      ...data,
      events: data.events.filter((event) => event.id !== eventId),
    });
  }
}

/** Moves the event between ranges too, so a drag-rescheduled event does not snap back. */
export async function optimisticallyPatchEvent(
  queryClient: QueryClient,
  eventId: string,
  patch: EventPatch,
): Promise<void> {
  const detailKey = QUERY_KEYS.eventDetail(eventId);
  await Promise.all([
    cancelLoadedEventQueries(queryClient, eventId, patch),
    queryClient.cancelQueries({ queryKey: detailKey }),
  ]);
  // An occurrence's detail holds its series row, which this edit does not describe.
  queryClient.setQueryData<CalendarEvent>(detailKey, (detail) =>
    detail?.id === eventId ? { ...detail, ...patch } : detail,
  );

  const allEventQueries = queryClient.getQueriesData<EventsResponse>({
    queryKey: QUERY_KEYS.eventsRoot(),
  });

  const previous = findCachedEvent(queryClient, eventId);
  if (!previous) return;
  const moved = { ...previous, ...patch, unsaved: true };
  for (const [queryKey, data] of allEventQueries) {
    if (!data) continue;
    const range = parseEventsQueryRange(queryKey);
    const exists = data.events.some((event) => event.id === eventId);
    const overlaps = range ? eventOverlapsRange(moved, range.start, range.end) : exists;
    if (!exists && !overlaps) continue;

    const events = !exists
      ? [moved, ...data.events]
      : !overlaps
        ? data.events.filter((event) => event.id !== eventId)
        : data.events.map((event) => event.id === eventId ? moved : event);
    showInRange(queryClient, queryKey, { ...data, events });
  }
}

/** Swaps the version on screen for the saved event, including ranges that reloaded without it. */
export function commitOptimisticEvent(
  queryClient: QueryClient,
  shownId: string,
  saved: CalendarEvent,
): void {
  const allEventQueries = queryClient.getQueriesData<EventsResponse>({
    queryKey: QUERY_KEYS.eventsRoot(),
  });

  for (const [queryKey, data] of allEventQueries) {
    if (!data) continue;

    const range = parseEventsQueryRange(queryKey);
    const overlaps = range
      ? eventOverlapsRange(saved, range.start, range.end)
      : false;
    const others = data.events.filter(
      (event) => event.id !== shownId && event.id !== saved.id,
    );
    if (!overlaps && others.length === data.events.length) continue;

    showInRange(queryClient, queryKey, {
      ...data,
      events: overlaps ? [saved, ...others] : others,
    });
  }
}

function isSingleEvent(event: CalendarEvent | undefined): event is CalendarEvent {
  return (
    !!event &&
    Number.isFinite(new Date(event.start).getTime()) &&
    Number.isFinite(new Date(event.end).getTime()) &&
    !resolveRecurringEventTarget(event)
  );
}

/** Refresh overlapping ranges once, even when both the old and new times fall in the same range; settles once those on screen are read. */
export function invalidateWrittenEvent(
  queryClient: QueryClient,
  versions: readonly (CalendarEvent | undefined)[],
): Promise<void> {
  const known = versions.every(isSingleEvent) ? versions : undefined;
  return queryClient.invalidateQueries({
    queryKey: QUERY_KEYS.eventsRoot(),
    predicate: (query) => {
      const range = parseEventsQueryRange(query.queryKey);
      return !known || !range || known.some((event) =>
        eventOverlapsRange(event, range.start, range.end),
      );
    },
  });
}

/** Builds a range from loaded ranges that fully cover it, so a new timeline page renders without a fetch. */
export function readCachedEventsForRange(
  queryClient: QueryClient,
  start: Date,
  end: Date,
): { data: EventsResponse; updatedAt: number } | undefined {
  const sources = queryClient
    .getQueriesData<EventsResponse>({ queryKey: QUERY_KEYS.eventsRoot() })
    .flatMap(([queryKey, data]) => {
      const range = parseEventsQueryRange(queryKey);
      if (!data || !range || range.end <= start || range.start >= end) {
        return [];
      }
      const state = queryClient.getQueryState(queryKey);
      // An invalidated source counts as never loaded, so a range seeded right after a save still refetches.
      const updatedAt = state?.isInvalidated ? 0 : (state?.dataUpdatedAt ?? 0);
      return [{ range, data, updatedAt }];
    })
    .sort((a, b) => a.range.start.getTime() - b.range.start.getTime());

  let coveredUntil = start.getTime();
  for (const { range } of sources) {
    if (range.start.getTime() > coveredUntil) break;
    coveredUntil = Math.max(coveredUntil, range.end.getTime());
  }
  if (sources.length === 0 || coveredUntil < end.getTime()) return undefined;

  const byRecency = [...sources].sort((a, b) => a.updatedAt - b.updatedAt);
  const events = new Map<string, CalendarEvent>();
  for (const { data } of byRecency) {
    for (const event of data.events) {
      if (eventOverlapsRange(event, start, end)) events.set(event.id, event);
    }
  }
  const newest = byRecency[byRecency.length - 1];

  return {
    data: { ...newest.data, events: [...events.values()] },
    // The oldest source decides staleness so the seeded range refetches no later than its inputs would.
    updatedAt: Math.min(...sources.map((source) => source.updatedAt)),
  };
}
