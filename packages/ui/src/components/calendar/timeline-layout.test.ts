import { describe, expect, it } from "@jest/globals";

import { createEvent } from "../../../test/calendar-event";
import {
  TIME_GRID_QUARTERS,
  layoutTimelineEvents,
  normalizeTimeGridRange,
} from "./timeline-layout";

function makeEvent(id: string, start: string, end: string) {
  return createEvent({ id, title: id, start, end });
}

function assertNoHorizontalOverlap(
  positioned: ReturnType<typeof layoutTimelineEvents>,
) {
  for (let i = 0; i < positioned.length; i++) {
    for (let j = i + 1; j < positioned.length; j++) {
      const a = positioned[i]!;
      const b = positioned[j]!;

      const aTop = a.top;
      const aBottom = a.top + a.height;
      const bTop = b.top;
      const bBottom = b.top + b.height;
      const verticallyOverlapping = aTop < bBottom && bTop < aBottom;

      if (!verticallyOverlapping) continue;

      const aRight = a.left + a.width;
      const bRight = b.left + b.width;
      const horizontallyOverlapping = a.left < bRight && b.left < aRight;

      expect(horizontallyOverlapping).toBe(false);
    }
  }
}

describe("layoutTimelineEvents", () => {
  const day = new Date("2026-06-16T00:00:00");
  const layoutOptions = {
    cellHeight: 72,
    widthStrategy: "no-overflow" as const,
  };

  it("uses equal 50% columns when one long event spans two non-overlapping events", () => {
    const events = [
      makeEvent("long", "2026-06-16T07:00:00", "2026-06-16T17:15:00"),
      makeEvent("short-a", "2026-06-16T07:00:00", "2026-06-16T09:30:00"),
      makeEvent("short-b", "2026-06-16T15:00:00", "2026-06-16T16:00:00"),
    ];

    const positioned = layoutTimelineEvents(events, day, layoutOptions);
    const byId = Object.fromEntries(
      positioned.map((item) => [item.event.id, item]),
    );

    expect(byId.long).toMatchObject({ left: 0, width: 0.5 });
    expect(byId["short-a"]).toMatchObject({ left: 0.5, width: 0.5 });
    expect(byId["short-b"]).toMatchObject({ left: 0.5, width: 0.5 });
    assertNoHorizontalOverlap(positioned);
  });

  it("uses equal thirds for three simultaneously overlapping events", () => {
    const events = [
      makeEvent("a", "2026-06-16T14:00:00", "2026-06-16T15:00:00"),
      makeEvent("b", "2026-06-16T14:15:00", "2026-06-16T17:15:00"),
      makeEvent("c", "2026-06-16T14:00:00", "2026-06-16T16:00:00"),
    ];

    const positioned = layoutTimelineEvents(events, day, layoutOptions);

    expect(positioned).toHaveLength(3);
    for (const item of positioned) {
      expect(item.width).toBeCloseTo(1 / 3, 5);
    }

    const leftPositions = positioned.map((item) => item.left).sort((a, b) => a - b);
    expect(leftPositions[0]).toBeCloseTo(0, 5);
    expect(leftPositions[1]).toBeCloseTo(1 / 3, 5);
    expect(leftPositions[2]).toBeCloseTo(2 / 3, 5);
    assertNoHorizontalOverlap(positioned);
  });

  it("keeps isolated events full width", () => {
    const events = [
      makeEvent("solo", "2026-06-16T09:00:00", "2026-06-16T10:00:00"),
    ];

    const positioned = layoutTimelineEvents(events, day, layoutOptions);

    expect(positioned[0]).toMatchObject({ left: 0, width: 1 });
  });

  const rows = (positioned: ReturnType<typeof layoutTimelineEvents>) =>
    positioned.map(({ event, top, height, left, width, zIndex }) => [
      event.id,
      top,
      height,
      left,
      width,
      zIndex,
    ]);

  it("keeps the exact zoned layout of a busy daylight-saving day", () => {
    const events = [
      makeEvent("through", "2026-03-28T12:00:00Z", "2026-03-30T12:00:00Z"),
      makeEvent("evening", "2026-03-29T19:00:00Z", "2026-03-29T19:30:00Z"),
      makeEvent("overnight-in", "2026-03-28T21:00:00Z", "2026-03-29T00:30:00Z"),
      makeEvent("tie-short", "2026-03-29T07:00:00Z", "2026-03-29T08:00:00Z"),
      makeEvent("tie-long", "2026-03-29T07:00:00Z", "2026-03-29T11:00:00Z"),
      makeEvent("tie-mid", "2026-03-29T07:00:00Z", "2026-03-29T09:00:00Z"),
      makeEvent("brief", "2026-03-29T08:00:00Z", "2026-03-29T08:05:00Z"),
      makeEvent("across-gap", "2026-03-29T00:30:00Z", "2026-03-29T02:00:00Z"),
      makeEvent("late-out", "2026-03-29T20:00:00Z", "2026-03-30T01:00:00Z"),
      makeEvent("after-tie", "2026-03-29T11:00:00Z", "2026-03-29T12:00:00Z"),
    ];

    const positioned = layoutTimelineEvents(events, new Date(2026, 2, 29), {
      cellHeight: 64,
      startHour: 1,
      sortByDurationOnTie: true,
      widthStrategy: "desktop-cascade",
      timezone: "Europe/Amsterdam",
    });

    expect(rows(positioned)).toEqual([
      ["through", -64, 1472, 0, 0.75, 10],
      ["overnight-in", -64, 96, 0.15, 0.65, 11],
      ["across-gap", 32, 96, 0.15, 0.65, 11],
      ["tie-long", 448, 256, 0.15, 0.65, 11],
      ["tie-mid", 448, 128, 0.3, 0.55, 12],
      ["tie-short", 448, 64, 0.44999999999999996, 0.44999999999999996, 13],
      ["brief", 512, 22, 0.44999999999999996, 0.44999999999999996, 13],
      ["after-tie", 704, 64, 0.15, 0.65, 11],
      ["evening", 1216, 32, 0.15, 0.65, 11],
      ["late-out", 1280, 128, 0.15, 0.65, 11],
    ]);
  });

  it("keeps the exact device-zone layout of events that cross midnight", () => {
    const events = [
      makeEvent("from-yesterday", "2026-06-15T22:00:00", "2026-06-16T01:30:00"),
      makeEvent("a", "2026-06-16T09:00:00", "2026-06-16T10:30:00"),
      makeEvent("b", "2026-06-16T09:30:00", "2026-06-16T11:00:00"),
      makeEvent("c", "2026-06-16T10:45:00", "2026-06-16T12:00:00"),
      makeEvent("solo", "2026-06-16T14:00:00", "2026-06-16T14:10:00"),
      makeEvent("into-tomorrow", "2026-06-16T23:00:00", "2026-06-17T02:00:00"),
    ];

    const positioned = layoutTimelineEvents(events, day, {
      cellHeight: 48,
      widthStrategy: "mobile-cascade",
    });

    expect(rows(positioned)).toEqual([
      ["from-yesterday", 0, 72, 0.02, 0.95, 10],
      ["a", 432, 72, 0.02, 0.92, 10],
      ["b", 456, 72, 0.18, 0.78, 11],
      ["c", 516, 60, 0.02, 0.92, 10],
      ["solo", 672, 22, 0.02, 0.95, 10],
      ["into-tomorrow", 1104, 48, 0.02, 0.95, 10],
    ]);
  });
});

describe("normalizeTimeGridRange", () => {
  it.each([
    ["a downward create drag", 36, 41, "create", { startQuarter: 36, endQuarter: 42 }],
    ["a reversed create drag", 41, 36, "create", { startQuarter: 36, endQuarter: 42 }],
    ["a create press without movement", 36, 36, "create", { startQuarter: 36, endQuarter: 37 }],
    ["an end resize", 36, 45, "resize-end", { startQuarter: 36, endQuarter: 46 }],
    ["an end resize above the start", 36, 30, "resize-end", { startQuarter: 36, endQuarter: 37 }],
    ["a start resize", 40, 33, "resize-start", { startQuarter: 33, endQuarter: 40 }],
    ["a start resize below the end", 40, 44, "resize-start", { startQuarter: 39, endQuarter: 40 }],
    ["a drag past the day end", 90, 140, "create", { startQuarter: 90, endQuarter: TIME_GRID_QUARTERS }],
    ["a drag before the day start", 4, -9, "create", { startQuarter: 0, endQuarter: 5 }],
  ] as const)("normalizes %s", (_name, anchor, current, mode, expected) => {
    expect(normalizeTimeGridRange(anchor, current, mode)).toEqual(expected);
  });
});
