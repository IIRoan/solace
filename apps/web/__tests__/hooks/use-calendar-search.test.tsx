/** @jest-environment jsdom */

import React, { act } from "react";
import { expect, it, jest } from "@jest/globals";
import { createRoot } from "react-dom/client";
import type { CalendarEvent } from "@workspace/calendar-core";

const mockEvent = {
  id: "holiday",
  title: "Holiday",
  calendarId: "c1",
  allDay: true,
  timezone: "UTC",
  start: new Date("2027-01-01T00:00:00Z"),
  end: new Date("2027-01-02T00:00:00Z"),
} as CalendarEvent;
const mockSetCurrentDate = jest.fn();

jest.mock("@workspace/ui/components/calendar", () => ({ useCalendarContext: () => ({ setCurrentDate: mockSetCurrentDate }) }));
jest.mock("@/components/command-palette-context", () => ({ useCommandPalette: () => ({ openEventEditor: jest.fn() }) }));
jest.mock("@/hooks/use-settings", () => ({ useSettings: () => ({ settings: { timezone: "America/New_York" } }) }));
jest.mock("@/hooks/use-now", () => ({ useNow: () => new Date("2026-12-20T12:00:00Z") }));
jest.mock("@/hooks/use-unified-search", () => ({
  useUnifiedSearch: () => ({ results: [{ source: "calendar", eventId: "holiday", event: mockEvent }], isFetching: false }),
}));

import { useCalendarSearch } from "@/hooks/use-calendar-search";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("moves the calendar to the day a found all-day event is listed under, west of UTC too", async () => {
  let search: ReturnType<typeof useCalendarSearch> | undefined;
  function Search() {
    const value = useCalendarSearch({ onClose: () => undefined });
    React.useEffect(() => {
      search = value;
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Search />));
  act(() => search?.setQuery("holiday"));
  await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
  const day = search?.days[0];
  expect(day?.key).toBe("2027-01-01");
  act(() => {
    if (day?.rows[0]) search?.openEvent(day.rows[0], true);
  });
  expect(mockSetCurrentDate).toHaveBeenCalledWith(new Date("2027-01-01T17:00:00Z"));
  act(() => root.unmount());
});
