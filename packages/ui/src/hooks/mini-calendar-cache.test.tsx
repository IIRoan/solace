/** @jest-environment jsdom */

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { useMiniCalendarMonthData } from "./use-mini-calendar-month-data";
import { useAutocompleteTimepicker } from "./use-autocomplete-timepicker";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("moves a dot when the cache replaces one event without changing the count", () => {
  const calendarMonth = new Date(2026, 0, 1);
  const event = (day: number) => ({
    id: "one", userId: "owner", calendarId: "cal", title: "Test",
    createdAt: calendarMonth, updatedAt: calendarMonth,
    start: new Date(Date.UTC(2026, 0, day, 9)), end: new Date(Date.UTC(2026, 0, day, 10)),
  });
  let events = [event(6)];
  const listeners = new Set<() => void>();
  const getCachedEventsForRange = Object.assign(() => events, {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  function Grid() {
    const { dayEventsMap } = useMiniCalendarMonthData({ calendarMonth, timezone: "UTC", getCachedEventsForRange, subscribeToCachedEvents: getCachedEventsForRange.subscribe });
    return <output>{[...dayEventsMap].find(([, rows]) => rows.length)?.[0]}</output>;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<Grid />));
  expect(container.textContent).toBe("2026-01-06");
  events = [event(7)];
  act(() => { for (const listener of listeners) listener(); });
  expect(container.textContent).toBe("2026-01-07");
  act(() => root.unmount());
  expect(listeners.size).toBe(0);
});

it("formats quarter-hour options in the chosen clock format", () => {
  const { timeOptions, formatTime } = useAutocompleteTimepicker({ timeFormat: "12h" });
  expect(timeOptions).toHaveLength(96);
  expect(formatTime(new Date(2026, 0, 1, 13, 15))).toBe("1:15 PM");
});
