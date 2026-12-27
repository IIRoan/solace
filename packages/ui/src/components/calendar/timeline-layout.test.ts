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
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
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

  it("draws events at the clock times of the grid on both clock-change days", () => {
    const top = (start: string, day: Date) =>
      layoutTimelineEvents(
        [makeEvent("noon", start, new Date(new Date(start).getTime() + 3_600_000).toISOString())],
        day,
        { cellHeight: 60, timezone: "Europe/Amsterdam" },
      ).map((item) => [item.top, item.height]);

    expect(top("2026-10-25T11:00:00Z", new Date(2026, 9, 25))).toEqual([[720, 60]]);
    expect(top("2027-03-28T10:00:00Z", new Date(2027, 2, 28))).toEqual([[720, 60]]);
  });

  it("gives every chip its own column on a busy clock-change day", () => {
    const events = [
      makeEvent("through", "2026-03-28T12:00:00Z", "2026-03-30T12:00:00Z"),
      makeEvent("evening", "2026-03-29T19:00:00Z", "2026-03-29T19:30:00Z"),
      makeEvent("overnight-in", "2026-03-28T21:00:00Z", "2026-03-29T00:30:00Z"),
      makeEvent("tie-short", "2026-03-29T07:00:00Z", "2026-03-29T08:00:00Z"),
      makeEvent("tie-long", "2026-03-29T07:00:00Z", "2026-03-29T11:00:00Z"),
      makeEvent("tie-mid", "2026-03-29T07:00:00Z", "2026-03-29T09:00:00Z"),
      makeEvent("brief", "2026-03-29T08:00:00Z", "2026-03-29T08:05:00Z"),
      makeEvent("late-out", "2026-03-29T20:00:00Z", "2026-03-30T01:00:00Z"),
    ];

    const positioned = layoutTimelineEvents(events, new Date(2026, 2, 29), {
      cellHeight: 60,
      timezone: "Europe/Amsterdam",
    });

    expect(rows(positioned)).toEqual([
      ["through", 0, 1440, 0, 0.25, 10],
      ["overnight-in", 0, 90, 0.25, 0.25, 11],
      ["tie-long", 540, 240, 0.25, 0.25, 11],
      ["tie-mid", 540, 120, 0.5, 0.25, 12],
      ["tie-short", 540, 60, 0.75, 0.25, 13],
      ["brief", 600, 20, 0.75, 0.25, 13],
      ["evening", 1260, 30, 0.25, 0.25, 11],
      ["late-out", 1320, 120, 0.25, 0.25, 11],
    ]);
  });

  it("puts short events side by side when their chips would cover each other", () => {
    const events = [
      makeEvent("stand-up", "2026-06-16T09:00:00Z", "2026-06-16T09:15:00Z"),
      makeEvent("rent", "2026-06-16T09:15:00Z", "2026-06-16T09:30:00Z"),
      makeEvent("walk", "2026-06-16T10:00:00Z", "2026-06-16T10:20:00Z"),
      makeEvent("call", "2026-06-16T10:20:00Z", "2026-06-16T10:40:00Z"),
    ];

    const positioned = layoutTimelineEvents(events, day, { cellHeight: 60, timezone: "UTC" });

    expect(rows(positioned)).toEqual([
      ["stand-up", 540, 20, 0, 0.5, 10],
      ["rent", 555, 20, 0.5, 0.5, 11],
      ["walk", 600, 20, 0, 1, 10],
      ["call", 620, 20, 0, 1, 10],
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
