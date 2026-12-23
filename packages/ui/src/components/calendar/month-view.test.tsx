/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";

import { MonthView } from "./month-view";

jest.mock("./month-day-cell", () => ({ MonthDayCell: () => <div /> }));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => act(() => root.unmount()));

function weekNumbers(month: string, weekStartDay: number): string[] {
  act(() =>
    root.render(
      <MonthView
        currentDate={new Date(`${month}-15T12:00:00Z`)}
        events={[]}
        onEventSelect={() => {}}
        onEventCreate={() => {}}
        showWeekNumbers
        timeFormat="24h"
        weekStartDay={weekStartDay}
        timezone="Europe/Amsterdam"
      />,
    ),
  );
  return Array.from(container.querySelectorAll("span"), (span) => span.textContent ?? "");
}

// The native month grid's test holds the same rows, so the two apps cannot drift apart.
it.each([
  ["2022-12", 0, ["49", "50", "51", "52", "53"]],
  ["2022-12", 1, ["49", "50", "51", "52", "53"]],
  ["2026-12", 1, ["49", "50", "51", "52", "1"]],
  ["2027-01", 1, ["1", "2", "3", "4", "5"]],
  ["2027-01", 0, ["1", "2", "3", "4", "5", "6"]],
])("numbers the weeks of %s starting on day %i", (month, weekStartDay, expected) => {
  expect(weekNumbers(month, weekStartDay)).toEqual(expected);
});
