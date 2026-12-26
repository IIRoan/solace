import { useRef, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  EVENTS_QUERY_KEY,
  getOperationWarningMessages,
  isSeriesEditReversible,
  resolveRecurringEventTarget,
  storedEventId,
  type CalendarEvent,
  type RecurrenceEditScope,
  type UpdateEventRequest,
} from "@workspace/calendar-core";
import type { EditRecurringEventInput } from "@workspace/calendar-client";
import type { MoveCalendarEvent } from "@workspace/ui/components/calendar";
import { toast } from "@workspace/ui/lib/toast";

import { findEventInCache, type UseCalendarDataReturn } from "./use-calendar-data";

type ScopeResolver = (scope: RecurrenceEditScope | null) => void;
type EventTimes = Pick<UpdateEventRequest, "start" | "end">;

const CHANGED_AGAIN = "This event was changed again, so this can't be undone.";

function isAt(event: CalendarEvent, { start, end }: EventTimes): boolean {
  return (
    new Date(event.start).toISOString() === start &&
    new Date(event.end).toISOString() === end
  );
}

/** When the newest copy of a series on screen was stored; every occurrence it generates carries that. */
function latestSeriesVersion(queryClient: QueryClient, seriesId: string): number {
  const versions = queryClient
    .getQueriesData<CalendarEvent[]>({ queryKey: EVENTS_QUERY_KEY })
    .flatMap(([, events]) => (Array.isArray(events) ? events : []))
    .filter(({ id }) => storedEventId(id) === seriesId)
    .map(({ updatedAt }) => new Date(updatedAt).getTime());
  return Math.max(0, ...versions);
}

/** Saves an event dropped or resized on the grid: a repeating one asks which occurrences change, and Undo puts it back. */
export function useMoveCalendarEvent({
  updateEvent,
  editRecurringEvent,
}: Pick<UseCalendarDataReturn, "updateEvent" | "editRecurringEvent">) {
  const queryClient = useQueryClient();
  const resolverRef = useRef<ScopeResolver | null>(null);
  // The grid shows a second move of a series before anything read since says it changed.
  const latestMovesRef = useRef(new Map<string, object>());
  const [pendingTitle, setPendingTitle] = useState<string | null>(null);

  const settle = (scope: RecurrenceEditScope | null) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setPendingTitle(null);
    resolve?.(scope);
  };

  /** A later change would be lost by going back; a moved series shows under other occurrence ids, so its version tells. */
  const isStillMoved = (
    event: CalendarEvent,
    saved: CalendarEvent,
    scope: RecurrenceEditScope | null,
    moved: EventTimes,
  ) => {
    const target = scope === "all" ? resolveRecurringEventTarget(event) : null;
    if (target && latestSeriesVersion(queryClient, target.parentEventId) > new Date(saved.updatedAt).getTime()) {
      return false;
    }
    if (target && !target.detachedEventId) return true;
    const shown =
      findEventInCache(queryClient, target ? event.id : saved.id) ??
      findEventInCache(queryClient, event.id);
    return shown !== null && isAt(shown, moved);
  };

  const moveEvent: MoveCalendarEvent = async (originalEvent, update) => {
    const event = findEventInCache(queryClient, originalEvent.id);
    if (!event) throw new Error("Event not found");
    const before = {
      ...update,
      start: new Date(event.start).toISOString(),
      end: new Date(event.end).toISOString(),
      allDay: event.allDay,
      // An all-day event's instants name other days when read in another zone.
      timezone: event.timezone ?? update.timezone,
    };
    const target = resolveRecurringEventTarget(event);
    let scope: RecurrenceEditScope | null = null;
    if (target) {
      resolverRef.current?.(null);
      scope = await new Promise<RecurrenceEditScope | null>((resolve) => {
        resolverRef.current = resolve;
        setPendingTitle(originalEvent.title);
      });
      if (!scope) return null;
    }

    // A series repeats in its own time zone, so a drag seen from another one must not replace it.
    const save = (
      moving: CalendarEvent,
      { timezone, ...times }: UpdateEventRequest,
      undoes?: EditRecurringEventInput["undoes"],
    ) =>
      scope
        ? editRecurringEvent({ event: moving, scope, updates: times, undoes })
        : updateEvent(moving.id, { ...times, timezone });
    const changed = scope === "all" && target ? target.parentEventId : event.id;
    const latestMoves = latestMovesRef.current;
    const [move, earlier] = [{}, latestMoves.get(changed)];
    latestMoves.set(changed, move);
    const saved = await save(event, update).catch((error: unknown) => {
      // A move that was not stored leaves the one before it to be undone.
      if (earlier && latestMoves.get(changed) === move) latestMoves.set(changed, earlier);
      throw error;
    });
    for (const message of getOperationWarningMessages(saved)) toast.warning(message);
    if (scope === "this_and_future") return { undo: null };
    if (scope === "all" && !isSeriesEditReversible(event, update)) return { undo: null };

    const undo = async () => {
      const isLatest = latestMoves.get(changed) === move;
      if (!isLatest || !isStillMoved(event, saved, scope, update)) throw new Error(CHANGED_AGAIN);
      // One moved occurrence has a row of its own now; a whole series is moved back through the same occurrence.
      const moved =
        scope === "all" && target?.parentEventId !== event.id
          ? {
              ...event,
              start: new Date(update.start),
              end: new Date(update.end),
              allDay: update.allDay ?? event.allDay,
            }
          : saved;
      for (const message of getOperationWarningMessages(await save(moved, before, { event, saved }))) {
        toast.warning(message);
      }
    };
    return { undo };
  };

  return {
    moveEvent,
    scopePrompt: {
      open: pendingTitle !== null,
      eventTitle: pendingTitle ?? "",
      onSelect: settle,
      onOpenChange: (open: boolean) => {
        if (!open) settle(null);
      },
    },
  };
}
