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
  sortEvents,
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

describe("getMonthDayBuckets", () => {
  it.each([
    ["Europe/Amsterdam", "America/Los_Angeles", new Date(2026, 2, 1), 1, 11],
    ["America/New_York", "Asia/Tokyo", new Date(2026, 10, 1), 0, 23],
    ["Pacific/Auckland", "UTC", new Date(2026, 8, 1), 6, 37],
  ])(
    "matches the per-day helpers for a generated month in %s",
    (timezone, otherTimezone, month, weekStartDay, seed) => {
      const events = generateMonthEvents(month, timezone, otherTimezone, seed);
      const days = getMonthGridWeeks(month, weekStartDay).flat();
      const buckets = getMonthDayBuckets(events, days, timezone);
      const seen = { dayEvents: 0, spanningEvents: 0, allEvents: 0 };

      expect(buckets.size).toBe(days.length);
      for (const day of days) {
        const dayEvents = getEventsForDay(events, day, timezone);
        const spanningEvents = getSpanningEventsForDay(events, day, timezone);
        const allEvents = getAllEventsForDay(events, day, timezone);
        const actual = buckets.get(day.toISOString());

        expect({
          dayEvents: ids(actual?.dayEvents ?? []),
          spanningEvents: ids(actual?.spanningEvents ?? []),
          allEvents: ids(actual?.allEvents ?? []),
          sortedAllDay: ids(actual?.sortedAllDay ?? []),
        }).toEqual({
          dayEvents: ids(dayEvents),
          spanningEvents: ids(spanningEvents),
          allEvents: ids(allEvents),
          sortedAllDay: ids(
            sortEvents([...spanningEvents, ...dayEvents], timezone),
          ),
        });
        seen.dayEvents += dayEvents.length;
        seen.spanningEvents += spanningEvents.length;
        seen.allEvents += allEvents.length;
      }

      expect(seen.dayEvents).toBeGreaterThan(10);
      expect(seen.spanningEvents).toBeGreaterThan(10);
      expect(seen.allEvents).toBeGreaterThan(seen.dayEvents);
    },
  );
});
