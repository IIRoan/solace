import type { QueryClient } from "@tanstack/react-query";
import {
  resolveRecurringEventTarget,
  storedEventId,
  type CalendarEvent,
  type RecurrenceEditScope,
} from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import {
  captureSessionDataScope,
  isSessionDataScopeCurrent,
  subscribeSessionDataScope,
  type SessionDataScope,
} from "@workspace/native-core/lib/session-data-lifecycle";
import {
  commitOptimisticEvent,
  dropCachedEvent,
  findCachedEvent,
  invalidateWrittenEvent,
  isListedEvent,
  isListedSince,
} from "./optimistic-events";

/** Event writes run one at a time in the order they were made, so a later edit is never overtaken by an earlier one. */
export const EVENT_WRITES = { id: "event-writes" };

export const SERIES_SAVING_NOTICE =
  "This repeating event is still being updated. Try again in a moment.";
export const SERIES_CHANGED_NOTICE =
  "This repeating event changed after you opened it. Open it again to make this change.";

/** An event as the server last had it, kept while unsaved changes to it are on screen. */
interface StoredEvent {
  event: CalendarEvent | undefined;
  detail: CalendarEvent | undefined;
  writes: number;
  /** One write was answered while others wait, so `event` is newer than what they were made from. */
  answered: boolean;
  /** Its create failed, and an event found under its id can be another device's. */
  foreign?: boolean;
  done: Promise<void>;
  finish: () => void;
}

interface PendingWrites {
  session: SessionDataScope | null;
  stored: Map<string, StoredEvent>;
  touched: (CalendarEvent | undefined)[];
  written: Set<string>;
  /** Series being changed as a whole: until they are read again, every occurrence on screen may be gone. */
  series: Map<string, PendingEventWrite>;
  /** When the server last answered such a change of each series, and which occurrence it was made on. */
  changed: Map<string, { at: number; eventId: string }>;
  /** Occurrences that changed id: one that was edited alone, or the tapped one of a moved series. */
  became: Map<string, CalendarEvent>;
  /** The newest change of each event or series; only that one can still be undone. */
  latest: Map<string, PendingEventWrite>;
}

export interface PendingEventWrite {
  event: CalendarEvent;
  key: string;
  pending: PendingWrites;
}

let pending: PendingWrites | null = null;

// The next account must neither wait for these writes nor find their events in memory.
subscribeSessionDataScope(() => {
  if (pending && !isSessionDataScopeCurrent(pending.session)) pending = null;
});

function openWrites(): PendingWrites {
  pending ??= {
    session: captureSessionDataScope(),
    stored: new Map(),
    touched: [],
    written: new Set(),
    series: new Map(),
    changed: new Map(),
    became: new Map(),
    latest: new Map(),
  };
  return pending;
}

function openStoredEvent(queryClient: QueryClient, eventId: string): StoredEvent {
  let finish = () => {};
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return {
    event: findCachedEvent(queryClient, eventId),
    detail: queryClient.getQueryData<CalendarEvent>(QUERY_KEYS.eventDetail(eventId)),
    writes: 0,
    answered: false,
    done,
    finish,
  };
}

/** While true, what the server answers is older than what is on screen. */
export function hasPendingEventWrites(): boolean {
  return (pending?.stored.size ?? 0) > 0;
}

/** Waits until no change to any event, or to one event and its series, is still on its way. */
export async function eventWritesSettled(eventId?: string): Promise<void> {
  const waiting = () =>
    [...(pending?.stored ?? [])].filter(
      ([id]) => !eventId || storedEventId(id) === storedEventId(eventId),
    );
  for (let open = waiting(); open.length > 0; open = waiting()) {
    await Promise.all(open.map(([, { done }]) => done));
  }
}

/** The event as the screen has it by now; while a change to it is on its way it keeps the id it was shown under. */
function shownEvent<T extends { id: string }>(
  queryClient: QueryClient,
  event: T,
  scope?: RecurrenceEditScope,
): T | CalendarEvent {
  if (pending?.stored.has(event.id)) return event;
  const became = pending?.became.get(event.id);
  // A series row stands for its first occurrence only in a change to that one alone.
  const follows = scope === "this_only" || storedEventId(event.id) !== event.id;
  // Listed again, the old id names an event once more, as after a series is moved back.
  return became && follows && !isListedEvent(queryClient, event.id)
    ? shownEvent(queryClient, became, scope)
    : event;
}

export function currentEventId(
  queryClient: QueryClient,
  eventId: string,
  scope?: RecurrenceEditScope,
): string {
  return shownEvent(queryClient, { id: eventId }, scope).id;
}

/** The stored event a change has to be sent to: an earlier write can have given it another id since it was shown. */
export function currentEvent(
  queryClient: QueryClient,
  event: CalendarEvent,
  scope?: RecurrenceEditScope,
): CalendarEvent {
  const shown = shownEvent(queryClient, event, scope);
  const stored = pending?.stored.get(shown.id);
  if (stored?.foreign) throw new Error("This event wasn't saved, so it can't be changed yet.");
  return (stored?.answered && stored.event) || shown;
}

function seriesId(event: CalendarEvent): string | undefined {
  return resolveRecurringEventTarget(event)?.parentEventId;
}

export function isSeriesSaving(event: CalendarEvent): boolean {
  const series = seriesId(event);
  return !!series && !!pending?.series.has(series);
}

/** Why an occurrence opened as `shownId` at `openedAt` cannot be changed: its series changed, and nothing read since lists it on that day. */
export function seriesRefusal(
  queryClient: QueryClient,
  event: CalendarEvent,
  shownId: string,
  openedAt: number,
): string | null {
  if (isSeriesSaving(event)) return SERIES_SAVING_NOTICE;
  const change = pending?.changed.get(seriesId(event) ?? "");
  if (!change || change.eventId === shownId) return null;
  // Out of every loaded range, what was opened after the change came from the changed series.
  const listed = isListedSince(queryClient, event, shownId, change.at) ?? openedAt > change.at;
  return listed ? null : SERIES_CHANGED_NOTICE;
}

export function isLatestEventWrite(write: PendingEventWrite): boolean {
  return pending === write.pending && write.pending.latest.get(write.key) === write;
}

/** True once the write that should have created the event failed, so a change to it has nothing to change. */
export function wasNeverStored({ event, pending: writes }: PendingEventWrite): boolean {
  const stored = writes.stored.get(event.id);
  return (
    storedEventId(event.id) === event.id &&
    !!stored?.answered &&
    (!!stored.foreign || (!stored.event && !stored.detail))
  );
}

/** Call before showing an unsaved change; an event with an earlier one still on its way keeps the version from before both. */
export function beginEventWrite(
  queryClient: QueryClient,
  shown: CalendarEvent,
  scope?: RecurrenceEditScope,
): PendingEventWrite {
  const writes = openWrites();
  const event = shownEvent(queryClient, shown, scope);
  const stored = writes.stored.get(event.id) ?? openStoredEvent(queryClient, event.id);
  stored.writes += 1;
  writes.stored.set(event.id, stored);

  const series = scope && scope !== "this_only" ? seriesId(event) : undefined;
  const write = { event, key: series ?? event.id, pending: writes };
  // One occurrence can be changed by itself and through its series; the later of the two is the one to undo.
  const parent = seriesId(event) ?? "";
  if (writes.latest.get(parent)?.event.id === event.id) writes.latest.set(parent, write);
  writes.latest.set(event.id, write).set(write.key, write);
  if (series) writes.series.set(series, write);
  return write;
}

interface EventWriteOutcome {
  failed?: boolean;
  /** A failed create of a shared id: changes waiting behind it could reach another device's event. */
  foreign?: boolean;
  /** Takes the event's place on screen; left out when only a refetch can tell, as for a changed series. */
  saved?: CalendarEvent;
  /** The tapped occurrence of a changed series, under the id the refetch will give it. */
  became?: CalendarEvent;
  /** The row the server answered with, which holds the details of `became` until they are read. */
  answer?: CalendarEvent;
  /** Versions whose ranges are read again; undefined stands for a series, which can change any range. */
  touched: readonly (CalendarEvent | undefined)[];
}

/** What a stored edit leaves behind; `times` are the ones the edited occurrence was given. */
export function editedEventOutcome(
  { event }: PendingEventWrite,
  scope: RecurrenceEditScope | undefined,
  saved: CalendarEvent,
  times: { start: string; end: string },
): EventWriteOutcome {
  if (!scope || scope === "this_only") {
    return { saved, touched: [scope ? undefined : event, saved] };
  }
  // The half takes the place of an occurrence that had a row of its own.
  if (scope === "this_and_future" && resolveRecurringEventTarget(event)?.detachedEventId) {
    return { saved, touched: [undefined, saved] };
  }
  // A split-off half starts at the edited occurrence, which the server lists under the half's own id.
  const start = new Date(times.start);
  const moved = { ...event, id: `${saved.id}_${start.toISOString()}`, start, end: new Date(times.end) };
  return { became: scope === "all" ? moved : saved, answer: saved, touched: [undefined, saved] };
}

/** A series row keeps its id when the series changes; only its first occurrence can move to a row of its own. */
function followOccurrence(
  queryClient: QueryClient,
  { event, pending: writes }: PendingEventWrite,
  { saved, became, answer }: EventWriteOutcome,
): void {
  const now = storedEventId(event.id) === event.id ? saved : (became ?? saved);
  if (!now || now.id === event.id) return;
  // Details open on the old id go on under the new one, which no range lists yet.
  if (answer && !writes.stored.has(now.id)) {
    queryClient.setQueryData(QUERY_KEYS.eventDetail(now.id), answer);
  }
  writes.became.set(event.id, now);
  // Following only ever leads forward, so an occurrence moved back to where it was cannot lead in circles.
  writes.became.delete(now.id);
}

/** Shows how a write ended, leaving a later unsaved change to the same event in place; false when its session is over and nothing of it may be shown. */
export function settleEventWrite(
  queryClient: QueryClient,
  write: PendingEventWrite,
  outcome: EventWriteOutcome,
): boolean {
  const { event, pending: writes } = write;
  if (writes !== pending || !isSessionDataScopeCurrent(writes.session)) return false;

  const { failed, foreign, saved, touched } = outcome;
  const stored = writes.stored.get(event.id);
  if (stored) {
    stored.writes -= 1;
    stored.answered = true;
    if (foreign || saved) stored.foreign = foreign;
    if (stored.writes > 0) {
      if (saved) stored.event = saved;
      if (stored.detail && saved?.id === event.id) stored.detail = saved;
    } else {
      writes.stored.delete(event.id);
      if (saved) commitOptimisticEvent(queryClient, event.id, saved);
      else if (failed && stored.event) commitOptimisticEvent(queryClient, event.id, stored.event);
      else if (failed) dropCachedEvent(queryClient, event.id);
      if (failed && stored.detail) {
        queryClient.setQueryData(QUERY_KEYS.eventDetail(event.id), stored.detail);
      }
      stored.finish();
    }
  }
  followOccurrence(queryClient, write, outcome);
  if (writes.series.has(write.key)) {
    writes.changed.set(write.key, { at: Date.now(), eventId: event.id });
    writes.written.add(write.key);
  }
  if (saved && write.key === event.id && isLatestEventWrite(write)) {
    write.key = saved.id;
    writes.latest.set(saved.id, write);
  }

  writes.touched.push(...touched);
  writes.written.add(storedEventId(event.id));
  // A refetch between two queued writes would show the event without the second.
  if (writes.stored.size === 0) readWrittenEvents(queryClient, writes);
  return true;
}

function readWrittenEvents(queryClient: QueryClient, writes: PendingWrites): void {
  const { touched, written } = writes;
  const readSeries = [...writes.series];
  writes.touched = [];
  writes.written = new Set();
  // repo-rules-allow async-promise-handling: invalidateQueries never rejects.
  void Promise.all([
    invalidateWrittenEvent(queryClient, touched),
    queryClient.invalidateQueries({
      queryKey: QUERY_KEYS.eventDetailsRoot(),
      // An occurrence with a row of its own can belong to another half once its series is split.
      predicate: ({ queryKey, state }) =>
        written.has(storedEventId(String(queryKey[1]))) ||
        written.has((state.data as CalendarEvent | undefined)?.parentEventId ?? ""),
    }),
  ]).then(() => {
    // A write made meanwhile stopped this refetch, so its own one frees the series.
    if (writes.stored.size > 0) return;
    for (const [series, write] of readSeries) {
      if (writes.series.get(series) === write) writes.series.delete(series);
    }
  });
}
