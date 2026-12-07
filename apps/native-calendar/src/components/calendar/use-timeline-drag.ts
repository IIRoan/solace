import { useCallback, useRef, type RefObject } from "react";
import type {
  OnCreateEventResponse,
  OnEventResponse,
} from "@howljs/calendar-kit";
import type { DecoratedCalendarEvent } from "@workspace/calendar-core";
import {
  kitCreatedRangeToInstants,
  kitDropToEventMove,
  kitDropToVisibleDate,
  shouldCommitDragVisibleDate,
  toKitPageDate,
  type KitEventMove,
  type TimelineKitView,
} from "./calendar-kit-adapter";

/** Moves dropped events and sweeps new ranges; the grid ignores page changes while a drag is running. */
export function useTimelineDrag({
  view,
  timezone,
  eventsById,
  lastDateKeyRef,
  onDateChange,
  onEventMove,
  onTimeRangeCreate,
}: {
  view: TimelineKitView;
  timezone: string;
  eventsById: ReadonlyMap<string, DecoratedCalendarEvent>;
  lastDateKeyRef: RefObject<string>;
  onDateChange: (date: Date, committed: boolean) => void;
  onEventMove: (move: KitEventMove) => void | Promise<void>;
  onTimeRangeCreate: (range: { start: string; end: string }) => void;
}) {
  const isDraggingRef = useRef(false);
  const dragOriginalRef = useRef<DecoratedCalendarEvent | null>(null);

  const handleDragEventStart = useCallback(
    (event: { id: string }) => {
      isDraggingRef.current = true;
      dragOriginalRef.current = eventsById.get(event.id) ?? null;
    },
    [eventsById],
  );

  const handleDragEventEnd = useCallback(
    async (dropped: OnEventResponse) => {
      const original =
        eventsById.get(dropped.id) ?? dragOriginalRef.current ?? undefined;
      isDraggingRef.current = false;
      dragOriginalRef.current = null;

      const move = kitDropToEventMove(dropped, original);
      if (move) {
        await onEventMove(move);
      }

      const destination = kitDropToVisibleDate(dropped, timezone);
      if (
        destination &&
        shouldCommitDragVisibleDate(
          toKitPageDate(view, destination),
          lastDateKeyRef.current,
        )
      ) {
        onDateChange(destination, true);
      }
    },
    [eventsById, lastDateKeyRef, onDateChange, onEventMove, timezone, view],
  );

  const handleDragCreateStart = useCallback(() => {
    isDraggingRef.current = true;
  }, []);

  const handleDragCreateEnd = useCallback(
    (created: OnCreateEventResponse) => {
      isDraggingRef.current = false;
      const range = kitCreatedRangeToInstants(created);
      if (range) onTimeRangeCreate(range);
    },
    [onTimeRangeCreate],
  );

  return {
    isDraggingRef,
    handleDragEventStart,
    handleDragEventEnd,
    handleDragCreateStart,
    handleDragCreateEnd,
  };
}
