import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  EVENTS_QUERY_KEY,
  getOperationWarningMessages,
  isRecurringSeriesMember,
  resolveRecurringEventTarget,
  type CalendarEvent,
  type RecurrenceEditScope,
  type UpdateEventRequest,
} from "@workspace/calendar-core";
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

/** Saves an event dropped or resized on the grid: a repeating one asks which occurrences change, and Undo puts it back. */
export function useMoveCalendarEvent({
  updateEvent,
  editRecurringEvent,
}: Pick<UseCalendarDataReturn, "updateEvent" | "editRecurringEvent">) {
  const queryClient = useQueryClient();
  const resolverRef = useRef<ScopeResolver | null>(null);
  const [pendingTitle, setPendingTitle] = useState<string | null>(null);

  const settle = (scope: RecurrenceEditScope | null) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setPendingTitle(null);
    resolve?.(scope);
  };

  /** A later change would be lost by going back; a moved series may show under other occurrence ids by now. */
  const isStillMoved = (
    event: CalendarEvent,
    saved: CalendarEvent,
    scope: RecurrenceEditScope | null,
    moved: EventTimes,
  ) => {
    const seriesId = resolveRecurringEventTarget(event)?.parentEventId;
    if (scope !== "all" || !seriesId) {
      const shown =
        findEventInCache(queryClient, saved.id) ?? findEventInCache(queryClient, event.id);
      return shown !== null && isAt(shown, moved);
    }
    return queryClient
      .getQueriesData<CalendarEvent[]>({ queryKey: EVENTS_QUERY_KEY })
      .some(
        ([, events]) =>
          Array.isArray(events) &&
          events.some(
            (candidate) =>
              isRecurringSeriesMember(candidate, seriesId) && isAt(candidate, moved),
          ),
      );
  };

  const moveEvent: MoveCalendarEvent = async (originalEvent, update) => {
    const event = findEventInCache(queryClient, originalEvent.id);
    if (!event) throw new Error("Event not found");
    const before = {
      ...update,
      start: new Date(event.start).toISOString(),
      end: new Date(event.end).toISOString(),
      allDay: event.allDay,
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

    const save = (moving: CalendarEvent, updates: UpdateEventRequest) =>
      scope
        ? editRecurringEvent({ event: moving, scope, updates })
        : updateEvent(moving.id, updates);
    const saved = await save(event, update);
    for (const message of getOperationWarningMessages(saved)) toast.warning(message);
    if (scope === "this_and_future") return { undo: null };

    const undo = async () => {
      if (!isStillMoved(event, saved, scope, update)) throw new Error(CHANGED_AGAIN);
      // One moved occurrence has a row of its own now; a whole series is moved back through the same occurrence.
      const moved =
        scope === "all" && target?.parentEventId !== event.id
          ? { ...event, start: new Date(update.start), end: new Date(update.end) }
          : saved;
      for (const message of getOperationWarningMessages(await save(moved, before))) {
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
