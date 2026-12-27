
import { groupEventSearchResultsByDay } from "./event-search-days";
import type { CalendarEvent } from "./types";

const NOW = new Date("2026-12-04T10:00:00.000Z");
const TIMEZONE = "Europe/Amsterdam";

function found(id: string, start: string, end: string, extra: Partial<CalendarEvent> = {}) {
  return {
    event: {
      id,
      title: id,
      start: new Date(start),
      end: new Date(end),
      calendarId: "calendar-1",
      userId: "user-1",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ...extra,
    } as CalendarEvent,
  };
}

function summary(days: ReturnType<typeof groupEventSearchResultsByDay<ReturnType<typeof found>>>) {
  return days.map((day) => [day.label, day.past, day.items.map((item) => item.result.event.id)]);
}

describe("groupEventSearchResultsByDay", () => {
  it("lists coming days from today, then past days going back", () => {
    const days = groupEventSearchResultsByDay(
      [
        found("retro", "2026-12-17T15:00:00.000Z", "2026-12-17T16:00:00.000Z"),
        found("old lunch", "2026-11-26T11:30:00.000Z", "2026-11-26T12:30:00.000Z"),
        found("lunch", "2026-12-04T13:30:00.000Z", "2026-12-04T14:30:00.000Z"),
        found("older lunch", "2025-11-20T11:30:00.000Z", "2025-11-20T12:30:00.000Z"),
        found("call", "2026-12-05T08:00:00.000Z", "2026-12-05T09:00:00.000Z"),
        found("breakfast", "2026-12-04T07:00:00.000Z", "2026-12-04T08:00:00.000Z"),
      ],
      NOW,
      TIMEZONE,
    );

    expect(summary(days)).toEqual([
      ["Today · Fri 4 Dec", false, ["breakfast", "lunch"]],
      ["Tomorrow · Sat 5 Dec", false, ["call"]],
      ["Thu 17 Dec", false, ["retro"]],
      ["Thu 26 Nov", true, ["old lunch"]],
      ["Thu 20 Nov 2025", true, ["older lunch"]],
    ]);
  });

  it("places a series on its next occurrence from today, at its own wall-clock time", () => {
    const [day] = groupEventSearchResultsByDay(
      [
        found("standup", "2026-09-07T08:30:00.000Z", "2026-09-07T08:45:00.000Z", {
          recurrence: JSON.stringify({ frequency: "weekly", interval: 1, timezone: TIMEZONE }),
        }),
      ],
      NOW,
      TIMEZONE,
    );

    expect(day?.label).toBe("Mon 7 Dec");
    expect(day?.items[0]?.start.toISOString()).toBe("2026-12-07T09:30:00.000Z");
    expect(day?.items[0]?.end.toISOString()).toBe("2026-12-07T09:45:00.000Z");
  });

  it("finds the next occurrence of a series that began more than a thousand occurrences ago", () => {
    const [day] = groupEventSearchResultsByDay(
      [
        found("journal", "2020-01-01T20:00:00.000Z", "2020-01-01T20:30:00.000Z", {
          recurrence: JSON.stringify({ frequency: "daily", interval: 1, timezone: TIMEZONE }),
        }),
      ],
      NOW,
      TIMEZONE,
    );

    expect(day?.label).toBe("Today · Fri 4 Dec");
    expect(day?.items[0]?.start.toISOString()).toBe("2026-12-04T20:00:00.000Z");
  });

  it("skips the dates of a series that were deleted or moved", () => {
    const [day] = groupEventSearchResultsByDay(
      [
        found("standup", "2026-09-07T08:30:00.000Z", "2026-09-07T08:45:00.000Z", {
          recurrence: JSON.stringify({ frequency: "weekly", interval: 1, timezone: TIMEZONE }),
          recurrenceExceptions: [
            { exceptionDate: "2026-12-07T09:30:00.000Z", type: "deleted", modifiedEventId: null },
            { exceptionDate: "2026-12-14T09:30:00.000Z", type: "modified", modifiedEventId: "moved" },
          ],
        }),
      ],
      NOW,
      TIMEZONE,
    );

    expect(day?.label).toBe("Mon 21 Dec");
  });

  it("counts an event already under way as today's", () => {
    const days = groupEventSearchResultsByDay(
      [found("trip", "2026-12-02T00:00:00.000Z", "2026-12-06T00:00:00.000Z", { allDay: true })],
      NOW,
      TIMEZONE,
    );

    expect(summary(days)).toEqual([["Today · Fri 4 Dec", false, ["trip"]]]);
  });
});
