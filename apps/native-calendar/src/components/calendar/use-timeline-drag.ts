import { useCallback, useRef, useState, type RefObject } from "react";
import type {
  OnCreateEventResponse,
  OnEventResponse,
  SelectedEventType,
} from "@howljs/calendar-kit";
import type { DecoratedCalendarEvent } from "@workspace/calendar-core";
import {
  kitCreatedRangeToInstants,
  kitDropToEventMove,
  kitDropToVisibleDate,
  shouldCommitDragVisibleDate,
  toKitPageDate,
  type KitEventMove,
  type KitResizeEdge,
  type TimelineKitView,
} from "./calendar-kit-adapter";

/** Moves and resizes events and sweeps new ranges; a long press let go in place selects the event so its edges can be dragged. */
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
  const resizeEdgeRef = useRef<KitResizeEdge>("bottom");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const clearSelection = useCallback(() => {
    // The kit can miss the end of a drag begun beside a selected event; a tap means it is over.
    isDraggingRef.current = false;
    setSelectedId(null);
  }, []);

  const handleDragEventStart = useCallback(
    (event: { id: string }) => {
      isDraggingRef.current = true;
      dragOriginalRef.current = eventsById.get(event.id) ?? null;
      setSelectedId(null);
    },
    [eventsById],
  );

  const finishDrag = useCallback(
    async (dropped: OnEventResponse | SelectedEventType, edge?: KitResizeEdge) => {
      const dragged = dragOriginalRef.current;
      isDraggingRef.current = false;
      dragOriginalRef.current = null;
      if (!dropped.id) return;

      const kitDrop = { ...dropped, id: dropped.id };
      const original = eventsById.get(dropped.id) ?? dragged ?? undefined;
      const move = kitDropToEventMove(kitDrop, original, edge);
      if (!move) {
        // Going to its day would scroll the grid, which lets go of the selection again.
        if (dropped.editable !== false) setSelectedId(dropped.id);
        return;
      }
      await onEventMove(move);

      const destination = kitDropToVisibleDate(kitDrop, timezone);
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

  const handleDragEventEnd = useCallback(
    (dropped: OnEventResponse) => finishDrag(dropped),
    [finishDrag],
  );

  const handleResizeStart = useCallback((edge: KitResizeEdge) => {
    resizeEdgeRef.current = edge;
  }, []);

  const handleResizeEnd = useCallback(
    (resized: SelectedEventType) => finishDrag(resized, resizeEdgeRef.current),
    [finishDrag],
  );

  const handleDragCreateStart = useCallback(() => {
    isDraggingRef.current = true;
    setSelectedId(null);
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
    selectedId,
    clearSelection,
    handleDragEventStart,
    handleDragEventEnd,
    handleResizeStart,
    handleResizeEnd,
    handleDragCreateStart,
    handleDragCreateEnd,
  };
}
