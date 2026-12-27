import { describe, expect, it } from "@jest/globals";
import {
  getMonthGridWeeks,
  pickerDateToAllDayUtcRange,
  wallClockToUtc,
} from "@workspace/calendar-core";
import { addDays } from "date-fns";

import { createEvent } from "../../../test/calendar-event";
import type { CalendarEvent } from "./types";
import {
  getAllEventsForDay,
  getEventsForDay,
  getMonthDayBuckets,
  getSpanningEventsForDay,
  type MonthDayBuckets,
} from "./utils";

const MINUTE = 60_000;
const TIMED_MINUTES = [0, 15, 45, 60, 90, 600, 1440, 1441, 4320, 14_400];
const ALL_DAY_LENGTHS = [0, 0, 1, 2, 6, 9];

function createRandom(seed: number) {
  let state = seed;
  return (bound: number) => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return Math.floor((state / 4_294_967_296) * bound);
  };
}

function generateMonthEvents(
  month: Date,
  viewerTimezone: string,
  otherTimezone: string,
  seed: number,
): CalendarEvent[] {
  const random = createRandom(seed);
  const gridStart = addDays(month, -8);
  const randomDay = () => addDays(gridStart, random(48));
  const events: CalendarEvent[] = [];
  const add = (start: Date, end: Date, extra: Partial<CalendarEvent> = {}) =>
    events.push(
      createEvent({ ...extra, id: `e${events.length}`, start, end }),
    );

  for (let index = 0; index < 20; index++) {
    const atMidnight = random(4) === 0;
    const start = wallClockToUtc(
      randomDay(),
      atMidnight ? 0 : random(24),
      atMidnight ? 0 : random(4) * 15,
      viewerTimezone,
    );
    const minutes = TIMED_MINUTES[random(TIMED_MINUTES.length)] ?? 0;
    add(start, new Date(start.getTime() + minutes * MINUTE));
  }

  for (let index = 0; index < 16; index++) {
    const firstDay = randomDay();
    const lastDay = addDays(
      firstDay,
      ALL_DAY_LENGTHS[random(ALL_DAY_LENGTHS.length)] ?? 0,
    );
    const timezone = random(3) === 0 ? otherTimezone : viewerTimezone;
    const extra = { allDay: true, timezone };
    const encoding = random(4);

    if (encoding === 0) {
      const range = pickerDateToAllDayUtcRange(firstDay, lastDay, timezone);
      add(range.start, range.end, extra);
    } else if (encoding === 1) {
      add(
        wallClockToUtc(firstDay, 0, 0, timezone),
        wallClockToUtc(addDays(lastDay, 1), 0, 0, timezone),
        extra,
      );
    } else if (encoding === 2) {
      add(
        new Date(
          Date.UTC(firstDay.getFullYear(), firstDay.getMonth(), firstDay.getDate()),
        ),
        new Date(
          Date.UTC(lastDay.getFullYear(), lastDay.getMonth(), lastDay.getDate() + 1),
        ),
        extra,
      );
    } else {
      const start = wallClockToUtc(firstDay, 0, 0, timezone);
      add(start, start, extra);
    }
  }

  return events;
}

const ids = (events: CalendarEvent[]) => events.map((event) => event.id);
const laneEvents = (buckets: MonthDayBuckets | undefined) =>
  (buckets?.lanes ?? []).filter((event) => event !== null);

describe("getMonthDayBuckets", () => {
  it.each([
    ["Europe/Amsterdam", "America/Los_Angeles", new Date(2026, 2, 1), 1, 11],
    ["America/New_York", "Asia/Tokyo", new Date(2026, 10, 1), 0, 23],
    ["Pacific/Auckland", "UTC", new Date(2026, 8, 1), 6, 37],
  ])(
    "matches the per-day helpers for a generated month in %s",
    (timezone, otherTimezone, month, weekStartDay, seed) => {
      const events = generateMonthEvents(month, timezone, otherTimezone, seed);
      const weeks = getMonthGridWeeks(month, weekStartDay);
      const buckets = getMonthDayBuckets(events, weeks, timezone);
      const seen = { dayEvents: 0, spanningEvents: 0, allEvents: 0 };

      expect(buckets.size).toBe(weeks.flat().length);
      for (const day of weeks.flat()) {
        const dayEvents = getEventsForDay(events, day, timezone);
        const spanningEvents = getSpanningEventsForDay(events, day, timezone);
        const allEvents = getAllEventsForDay(events, day, timezone);
        const actual = buckets.get(day.toISOString());

        expect(ids(actual?.allEvents ?? []).sort()).toEqual(ids(allEvents).sort());
        expect(ids(laneEvents(actual)).sort()).toEqual(
          ids([...spanningEvents, ...dayEvents]).sort(),
        );
        seen.dayEvents += dayEvents.length;
        seen.spanningEvents += spanningEvents.length;
        seen.allEvents += allEvents.length;
      }

      for (const week of weeks) {
        const laneById = new Map<string, number>();
        for (const day of week) {
          buckets.get(day.toISOString())?.lanes.forEach((event, lane) => {
            if (!event) return;
            expect(laneById.get(event.id) ?? lane).toBe(lane);
            laneById.set(event.id, lane);
          });
        }
      }

      expect(seen.dayEvents).toBeGreaterThan(10);
      expect(seen.spanningEvents).toBeGreaterThan(10);
      expect(seen.allEvents).toBeGreaterThan(seen.dayEvents);
    },
  );

  it("fills the lines a longer event leaves free without moving that event", () => {
    const at = (day: number, hour: number) => wallClockToUtc(new Date(2026, 11, day), hour, 0, "UTC");
    const events = [
      createEvent({ id: "swim", start: at(30, 8), end: at(30, 9) }),
      createEvent({ id: "trip", start: at(28, 9), end: at(31, 9) }),
      createEvent({ id: "school", start: at(28, 8), end: at(29, 9) }),
    ];
    const week = Array.from({ length: 7 }, (_, index) => new Date(2026, 11, 28 + index));
    const buckets = getMonthDayBuckets(events, [week], "UTC");

    expect(
      week.slice(0, 5).map((day) => buckets.get(day.toISOString())?.lanes.map((event) => event?.id ?? null)),
    ).toEqual([["school", "trip"], ["school", "trip"], ["swim", "trip"], [null, "trip"], []]);
  });
});
