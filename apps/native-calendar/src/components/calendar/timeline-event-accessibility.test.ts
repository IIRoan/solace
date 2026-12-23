import type { DecoratedCalendarEvent } from "@workspace/calendar-core";
import { wallClockToUtc } from "@workspace/calendar-core";
import { kitDropToEventMove } from "./calendar-kit-adapter";
import { timelineActionDrop, timelineEventActions } from "./timeline-event-accessibility";

const TIMEZONE = "Europe/Amsterdam";

function makeEvent(overrides: Partial<DecoratedCalendarEvent> = {}): DecoratedCalendarEvent {
  return {
    id: "evt-1",
    title: "Focus",
    calendarId: "cal-1",
    userId: "user-1",
    start: new Date("2026-08-18T07:00:00.000Z"),
    end: new Date("2026-08-18T08:00:00.000Z"),
    ...overrides,
  } as DecoratedCalendarEvent;
}

function moveFor(event: DecoratedCalendarEvent, action: string) {
  const drop = timelineActionDrop(event, action, TIMEZONE);
  return drop && kitDropToEventMove(drop.dropped, event, drop.edge);
}

it.each([
  ["move-earlier", "2026-08-18T06:45:00.000Z", "2026-08-18T07:45:00.000Z", false],
  ["move-later", "2026-08-18T07:15:00.000Z", "2026-08-18T08:15:00.000Z", false],
  ["move-previous-day", "2026-08-17T07:00:00.000Z", "2026-08-17T08:00:00.000Z", false],
  ["move-next-day", "2026-08-19T07:00:00.000Z", "2026-08-19T08:00:00.000Z", false],
  ["start-earlier", "2026-08-18T06:45:00.000Z", "2026-08-18T08:00:00.000Z", true],
  ["start-later", "2026-08-18T07:15:00.000Z", "2026-08-18T08:00:00.000Z", true],
  ["end-earlier", "2026-08-18T07:00:00.000Z", "2026-08-18T07:45:00.000Z", true],
  ["end-later", "2026-08-18T07:00:00.000Z", "2026-08-18T08:15:00.000Z", true],
])("%s saves what the same drag would", (action, start, end, resized) => {
  expect(timelineEventActions(makeEvent()).map(({ name }) => name)).toContain(action);
  expect(moveFor(makeEvent(), action)).toEqual({ eventId: "evt-1", start, end, resized });
});

it.each([
  ["into summer time", new Date(2026, 2, 28), "move-next-day", new Date(2026, 2, 29)],
  ["back into winter time", new Date(2026, 9, 25), "move-previous-day", new Date(2026, 9, 24)],
  ["over the end of a month", new Date(2026, 7, 31), "move-next-day", new Date(2026, 8, 1)],
])("keeps the time on the clock and the length %s", (_, from, action, to) => {
  const event = makeEvent({
    start: wallClockToUtc(from, 9, 30, TIMEZONE),
    end: wallClockToUtc(from, 11, 0, TIMEZONE),
  });
  expect(moveFor(event, action)).toEqual({
    eventId: "evt-1",
    start: wallClockToUtc(to, 9, 30, TIMEZONE).toISOString(),
    end: wallClockToUtc(to, 11, 0, TIMEZONE).toISOString(),
    resized: false,
  });
});

it.each([15, 20, 29])("does not make an event of %s minutes shorter than a drag can", (minutes) => {
  const event = makeEvent({ end: new Date(Date.UTC(2026, 7, 18, 7, minutes)) });
  const names = timelineEventActions(event).map(({ name }) => name);
  expect(names).toEqual([
    "move-earlier",
    "move-later",
    "move-previous-day",
    "move-next-day",
    "start-earlier",
    "end-later",
  ]);
  expect(timelineActionDrop(event, "end-earlier", TIMEZONE)).toBeNull();
  expect(timelineActionDrop(event, "start-later", TIMEZONE)).toBeNull();
});

it.each([
  ["an all-day event", { allDay: true }],
  ["an event over several days", { end: new Date("2026-08-20T08:00:00.000Z") }],
  ["an event from a feed", { isSynced: true }],
  ["a cancelled event", { isCancelled: true }],
])("does not move %s, as dragging does not", (_, overrides) => {
  expect(timelineActionDrop(makeEvent(overrides), "move-next-day", TIMEZONE)).toBeNull();
});

it("ignores an action it does not know", () => {
  expect(timelineActionDrop(makeEvent(), "activate", TIMEZONE)).toBeNull();
});
