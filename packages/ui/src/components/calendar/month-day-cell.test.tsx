/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";

import { createEvent } from "../../../test/calendar-event";
import { MonthDayCell } from "./month-day-cell";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const TIMEZONE = "Europe/Amsterdam";
const trip = createEvent({
  id: "trip",
  title: "Trip",
  allDay: true,
  timezone: TIMEZONE,
  start: new Date("2026-12-26T23:00:00.000Z"),
  end: new Date("2026-12-31T22:59:59.999Z"),
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function shownTitle(dayIndex: number, previousLaneCount: number): string | undefined {
  act(() =>
    root.render(
      <MonthDayCell
        day={new Date(2026, 11, 29)}
        currentDate={new Date(2026, 11, 1)}
        buckets={{ lanes: [null, trip], allEvents: [trip] }}
        previousLaneCount={previousLaneCount}
        weekIndex={1}
        dayIndex={dayIndex}
        isMounted
        compactView={false}
        timeFormat="24h"
        workingDays={[1, 2, 3, 4, 5]}
        timezone={TIMEZONE}
        resolvedTimezone={TIMEZONE}
        contentRef={{ current: null }}
        getVisibleEventCount={(total) => (total > 2 ? 1 : total)}
        onEventSelect={() => {}}
        onEventCreate={() => {}}
      />,
    ),
  );
  return container.querySelector("[data-event-id='trip'] > [aria-hidden]")?.textContent ?? undefined;
}

it("names a continuing event at the start of a week and where the day before hid it", () => {
  expect(shownTitle(2, 2)).toBe("");
  expect(shownTitle(0, 0)).toBe("Trip");
  expect(shownTitle(2, 3)).toBe("Trip");
});
