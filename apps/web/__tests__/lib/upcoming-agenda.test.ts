import { describe, expect, it } from "@jest/globals";

import { buildUpcomingAgenda } from "@/lib/upcoming-agenda";

const TIMEZONE = "Europe/Amsterdam";
const now = new Date("2026-12-03T12:00:00Z");
const event = (title: string, start: string, end: string, allDay = false) => ({
  title,
  start: new Date(start),
  end: new Date(end),
  allDay,
});
const agenda = (events: ReturnType<typeof event>[]) =>
  buildUpcomingAgenda(events, now, TIMEZONE, 7).map(({ label, events: shown }) => [
    label,
    shown.map(({ title }) => title),
  ]);

describe("buildUpcomingAgenda", () => {
  it("lists the next three days that have events, by start time with all-day events first", () => {
    expect(
      agenda([
        event("Late", "2026-12-03T20:00:00Z", "2026-12-03T21:00:00Z"),
        event("Early", "2026-12-03T08:00:00Z", "2026-12-03T09:00:00Z"),
        event("Holiday", "2026-12-04T00:00:00Z", "2026-12-04T23:59:59Z", true),
        event("Standup", "2026-12-04T08:00:00Z", "2026-12-04T09:00:00Z"),
        event("Weekend", "2026-12-06T10:00:00Z", "2026-12-06T11:00:00Z"),
        event("Fourth day", "2026-12-07T10:00:00Z", "2026-12-07T11:00:00Z"),
      ]),
    ).toEqual([
      ["Today", ["Early", "Late"]],
      ["Tomorrow", ["Holiday", "Standup"]],
      ["Sunday", ["Weekend"]],
    ]);
  });

  it("places an event on the account's day", () => {
    expect(agenda([event("Midnight call", "2026-12-03T23:30:00Z", "2026-12-04T00:30:00Z")])).toEqual([
      ["Tomorrow", ["Midnight call"]],
    ]);
  });

  it("is empty without events in the week ahead", () => {
    expect(agenda([event("Far", "2026-12-20T10:00:00Z", "2026-12-20T11:00:00Z")])).toEqual([]);
  });
});
