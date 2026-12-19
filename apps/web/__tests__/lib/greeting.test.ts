import { describe, expect, it } from "@jest/globals";
import type { CalendarEvent } from "@workspace/calendar-core";
import { describeUpNext, formatTimeOfDay } from "../../lib/greeting";

const zone = "Europe/Amsterdam";
// Friday 18 December 2026, 19:03 in Amsterdam.
const now = new Date("2026-12-18T18:03:00Z");

function event(start: string, end: string, title = "Muute standup"): CalendarEvent {
  // describeUpNext reads only these fields of the event.
  return { title, start: new Date(start), end: new Date(end) } as CalendarEvent;
}

describe("formatTimeOfDay", () => {
  it("follows the hour in the account's time zone", () => {
    expect(formatTimeOfDay(new Date("2026-12-18T08:00:00Z"), zone)).toBe(" morning");
    expect(formatTimeOfDay(new Date("2026-12-18T13:00:00Z"), zone)).toBe(" afternoon");
    expect(formatTimeOfDay(now, zone)).toBe(" evening");
  });
});

describe("describeUpNext", () => {
  it("names the weekday of a later event", () => {
    expect(describeUpNext(event("2026-12-21T08:05:00Z", "2026-12-21T08:30:00Z"), now, zone, "24h")).toBe(
      "Muute standup is up next, Monday at 09:05",
    );
  });

  it("says today for an event later the same day", () => {
    expect(describeUpNext(event("2026-12-18T20:00:00Z", "2026-12-18T21:00:00Z", "Dinner"), now, zone, "24h")).toBe(
      "Dinner is up next, today at 21:00",
    );
  });

  it("says when a running event ends", () => {
    expect(describeUpNext(event("2026-12-18T17:30:00Z", "2026-12-18T19:00:00Z", "Call"), now, zone, "24h")).toBe(
      "Call is on now, until 20:00",
    );
  });
});
