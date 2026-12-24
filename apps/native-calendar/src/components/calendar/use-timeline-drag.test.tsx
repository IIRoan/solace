/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DecoratedCalendarEvent } from "@workspace/calendar-core";
import { useTimelineDrag } from "./use-timeline-drag";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const TIMEZONE = "Europe/Amsterdam";
const event = {
  id: "event-1",
  title: "Focus",
  calendarId: "cal-1",
  userId: "user-1",
  start: new Date("2026-08-18T07:00:00.000Z"),
  end: new Date("2026-08-18T08:00:00.000Z"),
} as DecoratedCalendarEvent;
const eventsById = new Map([[event.id, event]]);
const lastDateKeyRef = { current: "2026-08-16" };
const onDateChange = jest.fn();
const onEventMove = jest.fn();
const onTimeRangeCreate = jest.fn();

const at = (start: string, end: string) => ({
  id: event.id,
  localId: event.id,
  start: { dateTime: `2026-08-18T${start}:00.000+02:00`, timeZone: TIMEZONE },
  end: { dateTime: `2026-08-18T${end}:00.000+02:00`, timeZone: TIMEZONE },
});

let drag: ReturnType<typeof useTimelineDrag>;
let root: Root;

function Probe() {
  const value = useTimelineDrag({
    view: "3day",
    timezone: TIMEZONE,
    eventsById,
    lastDateKeyRef,
    onDateChange,
    onEventMove,
    onTimeRangeCreate,
  });
  useEffect(() => {
    drag = value;
  });
  return null;
}

beforeEach(() => {
  jest.resetAllMocks();
  root = createRoot(document.createElement("div"));
  act(() => root.render(<Probe />));
});
afterEach(() => act(() => root.unmount()));

it("selects an event let go in place without going to its day, which would drop the selection", async () => {
  act(() => drag.handleDragEventStart(event));
  expect(drag.isDraggingRef.current).toBe(true);
  await act(async () => drag.handleDragEventEnd(at("09:00", "10:00")));
  expect(drag.selectedId).toBe(event.id);
  expect(drag.isDraggingRef.current).toBe(false);
  expect(onEventMove).not.toHaveBeenCalled();
  expect(onDateChange).not.toHaveBeenCalled();
});

it("moves a dropped event and goes to the day it landed on", async () => {
  act(() => drag.handleDragEventStart(event));
  await act(async () => drag.handleDragEventEnd(at("11:00", "12:00")));
  expect(onEventMove).toHaveBeenCalledWith({
    eventId: event.id,
    start: "2026-08-18T09:00:00.000Z",
    end: "2026-08-18T10:00:00.000Z",
    resized: false,
  });
  expect(onDateChange).toHaveBeenCalledWith(new Date(2026, 7, 18), true);
  expect(drag.selectedId).toBeNull();
});

it.each([
  ["top", at("08:00", "10:15"), "2026-08-18T06:00:00.000Z", "2026-08-18T08:00:00.000Z"],
  ["bottom", at("08:45", "11:00"), "2026-08-18T07:00:00.000Z", "2026-08-18T09:00:00.000Z"],
] as const)("moves only the %s edge that was dragged", async (edge, resized, start, end) => {
  act(() => drag.handleResizeStart(edge));
  await act(async () => drag.handleResizeEnd(resized));
  expect(onEventMove).toHaveBeenCalledWith({ eventId: event.id, start, end, resized: true });
});

it("moves an event to the next day from a screen reader's action and follows it there", async () => {
  await act(async () => drag.handleDragEventEnd(at("09:00", "10:00")));
  expect(drag.selectedId).toBe(event.id);
  await act(async () => drag.handleEventAction(event.id, "move-next-day"));
  expect(onEventMove).toHaveBeenCalledWith({
    eventId: event.id,
    start: "2026-08-19T07:00:00.000Z",
    end: "2026-08-19T08:00:00.000Z",
    resized: false,
  });
  expect(onDateChange).toHaveBeenCalledWith(new Date(2026, 7, 19), true);
  expect(drag.selectedId).toBeNull();
});

it("resizes from a screen reader's action, and leaves an event it no longer knows alone", async () => {
  await act(async () => drag.handleEventAction(event.id, "end-later"));
  expect(onEventMove).toHaveBeenCalledWith({
    eventId: event.id,
    start: "2026-08-18T07:00:00.000Z",
    end: "2026-08-18T08:15:00.000Z",
    resized: true,
  });
  onEventMove.mockClear();
  await act(async () => drag.handleEventAction("event-gone", "end-later"));
  expect(onEventMove).not.toHaveBeenCalled();
});

it("follows swipes again after a tap when the kit never said the drag had ended", () => {
  act(() => drag.handleDragEventStart(event));
  act(() => drag.clearSelection());
  expect(drag.isDraggingRef.current).toBe(false);
});

it("stops dragging even when the kit no longer knows which event it was", async () => {
  act(() => drag.handleDragEventStart(event));
  await act(async () => drag.handleResizeEnd({ ...at("11:00", "12:00"), id: undefined }));
  expect(drag.isDraggingRef.current).toBe(false);
  expect(onEventMove).not.toHaveBeenCalled();
});
