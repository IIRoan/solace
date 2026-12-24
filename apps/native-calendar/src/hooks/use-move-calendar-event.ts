import { useCallback, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  persistRecurringEventEdit,
  type EditRecurringEventInput,
} from "@workspace/calendar-client";
import {
  afterPaint,
  getErrorMessage,
  isSeriesEditReversible,
  resolveRecurringEventTarget,
  type CalendarEvent,
  type RecurrenceEditScope,
} from "@workspace/calendar-core";
import { calendarApiService } from "@workspace/native-core/lib/api";
import { toastOperationWarnings } from "@workspace/native-core/lib/operation-warnings";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import type { KitEventMove } from "@/components/calendar/calendar-kit-adapter";
import { findCachedEvent, optimisticallyPatchEvent } from "@/lib/optimistic-events";
import {
  EVENT_WRITES,
  SERIES_SAVING_NOTICE,
  beginEventWrite,
  currentEvent,
  currentEventId,
  editedEventOutcome,
  isLatestEventWrite,
  seriesRefusal,
  settleEventWrite,
  type PendingEventWrite,
} from "@/lib/pending-event-writes";

interface EventTimeChange {
  event: CalendarEvent;
  start: string;
  end: string;
  /** Which part of a series changes; left out for an event that stands alone. */
  scope?: RecurrenceEditScope;
  resized: boolean;
  /** Set on the change an Undo makes. */
  undoes?: EditRecurringEventInput["undoes"];
}

/** The change that puts the old times back, or null when a series was split or has no single way back. */
function undoTimeChange(
  { event, scope, start, end, resized }: EventTimeChange,
  saved: CalendarEvent,
): EventTimeChange | null {
  if (scope === "this_and_future") return null;
  const before = {
    start: new Date(event.start).toISOString(),
    end: new Date(event.end).toISOString(),
    resized,
    undoes: { event, saved },
  };
  // One moved occurrence now has a row of its own.
  if (scope !== "all") return { ...before, scope, event: saved };
  if (!isSeriesEditReversible(event, { start, end })) return null;
  const isSeriesRow = resolveRecurringEventTarget(event)?.parentEventId === event.id;
  return {
    ...before,
    scope,
    event: isSeriesRow
      ? saved
      : { ...event, start: new Date(start), end: new Date(end) },
  };
}

function doneMessage({ undoes, resized }: EventTimeChange): string {
  if (undoes) return resized ? "Event length restored" : "Event moved back";
  return resized ? "Event resized" : "Event moved";
}

/** Moves or resizes an event dropped on the timeline: a repeating one asks which occurrences change, and Undo puts it back. */
export function useMoveCalendarEvent(timezone: string) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const answerRef = useRef<((scope: RecurrenceEditScope | null) => void) | null>(null);
  const [asking, setAsking] = useState(false);

  const answerScope = useCallback((scope: RecurrenceEditScope | null) => {
    const answer = answerRef.current;
    answerRef.current = null;
    setAsking(false);
    answer?.(scope);
  }, []);

  const { mutate } = useMutation({
    scope: EVENT_WRITES,
    mutationFn: async ({ event: shown, scope, start, end, undoes }: EventTimeChange) => {
      // What Undo goes back to: the place on screen can be one an earlier, failed move never got stored.
      const before = currentEvent(queryClient, shown, scope);
      const saved = scope
        ? await persistRecurringEventEdit(calendarApiService, {
            event: before,
            scope,
            updates: { start, end },
            undoes,
          })
        : await calendarApiService.updateEvent(before.id, { start, end, timezone });
      return { saved, before };
    },
    onMutate: async ({ event, scope, start, end }) => {
      const write = beginEventWrite(queryClient, event, scope);
      await optimisticallyPatchEvent(queryClient, write.event.id, {
        start: new Date(start),
        end: new Date(end),
      });
      return { write };
    },
    onSuccess: ({ saved, before }, change, { write }) => {
      const outcome = editedEventOutcome(write, change.scope, saved, change);
      if (!settleEventWrite(queryClient, write, outcome)) return;
      const undo = change.undoes ? null : undoTimeChange({ ...change, event: before }, saved);
      toast(
        doneMessage(change),
        "success",
        undo
          ? { action: { label: "Undo", onPress: () => undoMove(undo, write) } }
          : undefined,
      );
      toastOperationWarnings(toast, saved);
    },
    onError: (err: unknown, { scope, resized }, context) => {
      if (!context) return;
      const { write } = context;
      const outcome = { failed: true, touched: [scope ? undefined : write.event] };
      if (!settleEventWrite(queryClient, write, outcome)) return;
      toast(getErrorMessage(err, resized ? "Failed to resize event" : "Failed to move event"), "error");
    },
  });

  /** An older offer would also throw away what was changed after it. */
  const undoMove = (undo: EventTimeChange, write: PendingEventWrite) => {
    if (isLatestEventWrite(write)) mutate(undo);
    else toast("This event was changed again, so this can't be undone.", "error");
  };

  /** Settles once the grid shows the outcome, so the drag preview never uncovers the old place; it never rejects. */
  const moveEvent = useCallback(
    async ({ eventId, start, end, resized }: KitEventMove) => {
      const droppedAt = Date.now();
      let event = findCachedEvent(queryClient, eventId);
      if (!event) return;
      let scope: RecurrenceEditScope | undefined;
      if (resolveRecurringEventTarget(event)) {
        answerRef.current?.(null);
        const answer = await new Promise<RecurrenceEditScope | null>((resolve) => {
          answerRef.current = resolve;
          setAsking(true);
        });
        if (!answer) return;
        scope = answer;
        // An earlier change to the series can have been saved while the prompt was open.
        const refusal = seriesRefusal(queryClient, event, event.id, droppedAt);
        event = refusal
          ? undefined
          : findCachedEvent(queryClient, currentEventId(queryClient, event.id, scope));
        if (!event) {
          toast(refusal === SERIES_SAVING_NOTICE ? refusal : "This event changed in the meantime. Try again.", "error");
          return;
        }
      }
      mutate({ event, scope, start, end, resized });
      await new Promise<void>((resolve) => {
        afterPaint(resolve);
      });
    },
    [mutate, queryClient, toast],
  );

  return { moveEvent, asking, answerScope };
}
