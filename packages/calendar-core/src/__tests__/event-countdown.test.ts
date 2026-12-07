import { describe, expect, it } from "@jest/globals";

import { findNextEvent, formatEventCountdown } from "../event-countdown";
import type { EventParticipant } from "../types";

const now = new Date("2099-03-02T14:20:00Z");
const at = (time: string) => new Date(`2099-03-02T${time}:00Z`);

describe("formatEventCountdown", () => {
  it.each([
    ["14:21", "15:00", "in 1 minute"],
    ["15:00", "16:15", "in 40 minutes"],
    ["15:20", "16:00", "in 1 hour"],
    ["18:00", "19:00", "in 4 hours"],
    ["14:00", "14:30", "now"],
    ["13:00", "14:20", null],
  ])("%s to %s reads %s", (start, end, label) => {
    expect(formatEventCountdown(at(start), at(end), now)).toBe(label);
  });

  it("leaves events more than half a day away to their date", () => {
    expect(formatEventCountdown(new Date("2099-03-03T09:00:00Z"), new Date("2099-03-03T10:00:00Z"), now)).toBeNull();
  });
});

describe("findNextEvent", () => {
  const event = (id: string, start: string, end: string, extra: object = {}) => ({
    id,
    start: at(start),
    end: at(end),
    allDay: false,
    userId: "user",
    ...extra,
  });
  const declined: EventParticipant = {
    id: "participant",
    eventId: "declined",
    userId: "user",
    email: "sam@example.com",
    role: "attendee",
    status: "declined",
  };

  it("picks the soonest timed event that has not ended", () => {
    expect(findNextEvent([event("late", "18:00", "19:00"), event("past", "13:00", "14:00"), event("soon", "15:00", "16:00")], now)?.id).toBe("soon");
  });

  it("prefers the one running now", () => {
    expect(findNextEvent([event("soon", "15:00", "16:00"), event("running", "14:00", "15:30")], now)?.id).toBe("running");
  });

  it("skips all-day, cancelled and declined events", () => {
    expect(
      findNextEvent(
        [
          event("day", "00:00", "23:59", { allDay: true }),
          event("cancelled", "14:30", "15:00", { isCancelled: true }),
          event("declined", "14:40", "15:00", { participants: [declined] }),
        ],
        now,
      ),
    ).toBeNull();
  });
});
