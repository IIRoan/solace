import {
  isRecurringSeriesMember,
  occurrenceOfSeries,
  resolveRecurringEventTarget,
  shiftRecurrenceRule,
  shiftRecurringSeriesTimes,
  toRecurringEventUpdates,
} from "../recurring-event-target";
import type { CalendarEvent } from "../types";

const start = new Date("2026-06-03T09:00:00.000Z");

describe("resolveRecurringEventTarget", () => {
  it("reads the parent id and original occurrence date from a generated instance id", () => {
    expect(
      resolveRecurringEventTarget({
        id: "series-1_2026-06-03T09:00:00.000Z",
        start: new Date("2026-06-04T12:00:00.000Z"),
        parentEventId: "series-1",
        isRecurringInstance: true,
      }),
    ).toEqual({
      parentEventId: "series-1",
      occurrenceDate: "2026-06-03T09:00:00.000Z",
      detachedEventId: null,
    });
  });

  it("falls back to the id prefix when the instance has no parentEventId", () => {
    expect(
      resolveRecurringEventTarget({
        id: "series-1_2026-06-03T09:00:00Z",
        start,
      })?.parentEventId,
    ).toBe("series-1");
  });

  it("targets the series itself for the first occurrence", () => {
    expect(
      resolveRecurringEventTarget({
        id: "series-1",
        start,
        recurrence: "FREQ=WEEKLY",
      }),
    ).toEqual({
      parentEventId: "series-1",
      occurrenceDate: "2026-06-03T09:00:00.000Z",
      detachedEventId: null,
    });
  });

  it("keeps the detached row id for an already edited occurrence", () => {
    expect(
      resolveRecurringEventTarget({
        id: "exception-1",
        start: new Date("2026-06-10T09:00:00.000Z"),
        parentEventId: "series-1",
      }),
    ).toEqual({
      parentEventId: "series-1",
      occurrenceDate: "2026-06-10T09:00:00.000Z",
      detachedEventId: "exception-1",
    });
  });

  it("returns null for single events", () => {
    expect(resolveRecurringEventTarget({ id: "event-1", start })).toBeNull();
    expect(resolveRecurringEventTarget(null)).toBeNull();
  });
});

describe("isRecurringSeriesMember", () => {
  it("matches the series, its instances and its detached exceptions only", () => {
    expect(isRecurringSeriesMember({ id: "series-1" }, "series-1")).toBe(true);
    expect(
      isRecurringSeriesMember(
        { id: "series-1_2026-06-03T09:00:00.000Z" },
        "series-1",
      ),
    ).toBe(true);
    expect(
      isRecurringSeriesMember(
        { id: "exception-1", parentEventId: "series-1" },
        "series-1",
      ),
    ).toBe(true);
    expect(isRecurringSeriesMember({ id: "series-10" }, "series-1")).toBe(
      false,
    );
  });
});

describe("toRecurringEventUpdates", () => {
  it("preserves supported attendee and timezone changes", () => {
    expect(
      toRecurringEventUpdates({
        title: "Standup",
        start: "2026-06-03T10:00:00.000Z",
        allDay: false,
        timezone: "Europe/Amsterdam",
        participants: [],
        reminder: null,
        recurrence: null,
        encryptedTitle: "ciphertext",
      }),
    ).toEqual({
      title: "Standup",
      start: "2026-06-03T10:00:00.000Z",
      allDay: false,
      timezone: "Europe/Amsterdam",
      participants: [],
    });
  });

  it("keeps numeric reminders and string recurrence rules", () => {
    expect(
      toRecurringEventUpdates({ reminder: 15, recurrence: "FREQ=DAILY" }),
    ).toEqual({ reminder: 15, recurrence: "FREQ=DAILY" });
  });
});

describe("shiftRecurringSeriesTimes", () => {
  it("preserves wall-clock time when a move crosses DST", () => {
    expect(
      shiftRecurringSeriesTimes({
        series: { start: "2026-02-01T09:00:00Z", end: "2026-02-01T10:00:00Z" },
        occurrence: {
          start: "2026-03-28T09:00:00Z",
          end: "2026-03-28T10:00:00Z",
        },
        next: { start: "2026-03-29T08:00:00Z", end: "2026-03-29T09:00:00Z" },
        timezone: "Europe/Amsterdam",
      }),
    ).toEqual({
      start: "2026-02-02T09:00:00.000Z",
      end: "2026-02-02T10:00:00.000Z",
    });
  });

  it("moves the series start by the occurrence delta instead of jumping to the occurrence", () => {
    expect(
      shiftRecurringSeriesTimes({
        series: {
          start: "2026-06-01T09:00:00.000Z",
          end: "2026-06-01T10:00:00.000Z",
        },
        occurrence: {
          start: "2026-06-08T09:00:00.000Z",
          end: "2026-06-08T10:00:00.000Z",
        },
        next: {
          start: "2026-06-08T11:30:00.000Z",
          end: "2026-06-08T12:30:00.000Z",
        },
      }),
    ).toEqual({
      start: "2026-06-01T11:30:00.000Z",
      end: "2026-06-01T12:30:00.000Z",
    });
  });

  it("omits unchanged times", () => {
    expect(
      shiftRecurringSeriesTimes({
        series: {
          start: "2026-06-01T09:00:00.000Z",
          end: "2026-06-01T10:00:00.000Z",
        },
        occurrence: {
          start: "2026-06-08T09:00:00.000Z",
          end: "2026-06-08T10:00:00.000Z",
        },
        next: {
          start: "2026-06-08T09:00:00.000Z",
          end: "2026-06-08T11:00:00.000Z",
        },
      }),
    ).toEqual({ end: "2026-06-01T11:00:00.000Z" });
  });
});

describe("occurrenceOfSeries", () => {
  it("gives an occurrence its own date and the series' length, content and parent", () => {
    const series = {
      id: "series-1",
      title: "Standup",
      recurrence: '{"frequency":"weekly","interval":1}',
      start,
      end: new Date("2026-06-03T09:30:00.000Z"),
    } as CalendarEvent;
    const occurrence = occurrenceOfSeries(series, "series-1_2026-07-01T09:00:00.000Z");
    expect(occurrence).toMatchObject({
      title: "Standup",
      start: new Date("2026-07-01T09:00:00.000Z"),
      end: new Date("2026-07-01T09:30:00.000Z"),
    });
    expect(resolveRecurringEventTarget(occurrence)).toEqual({
      parentEventId: "series-1",
      occurrenceDate: "2026-07-01T09:00:00.000Z",
      detachedEventId: null,
    });
  });
});

describe("shiftRecurrenceRule", () => {
  const rule = (fields: object) => JSON.stringify({ frequency: "weekly", interval: 1, ...fields });
  const monday = "2026-06-01T09:00:00.000Z";
  const tuesday = "2026-06-02T09:00:00.000Z";

  it.each([
    ["the weekday", { byWeekDay: [1] }, tuesday, { byWeekDay: [2] }],
    ["every weekday", { byWeekDay: [1, 3, 6] }, tuesday, { byWeekDay: [2, 4, 0] }],
    ["the weekday backwards", { byWeekDay: [1] }, "2026-05-30T09:00:00.000Z", { byWeekDay: [6] }],
    ["the day of the month", { frequency: "monthly", byMonthDay: [1] }, "2026-06-05T09:00:00.000Z", { frequency: "monthly", byMonthDay: [5] }],
    ["the date of the year", { frequency: "yearly", byMonthDay: [1], byMonth: [6] }, "2026-05-31T09:00:00.000Z", { frequency: "yearly", byMonthDay: [31], byMonth: [5] }],
  ])("moves %s with the first day", (_name, before, to, after) => {
    expect(JSON.parse(shiftRecurrenceRule(rule(before), monday, to))).toEqual(JSON.parse(rule(after)));
  });

  it.each([
    ["the same day", { byWeekDay: [1] }, "2026-06-01T15:00:00.000Z"],
    ["a rule that names no day", {}, tuesday],
    ["several days of every second week", { interval: 2, byWeekDay: [1, 5] }, tuesday],
    ["several days of the month", { frequency: "monthly", byMonthDay: [1, 15] }, tuesday],
  ])("keeps the rule for %s", (_name, fields, to) => {
    expect(JSON.parse(shiftRecurrenceRule(rule(fields), monday, to))).toEqual(JSON.parse(rule(fields)));
  });

  it("counts days in the zone the rule is read in", () => {
    // 23:30 to 00:30 in Amsterdam crosses midnight there but not in UTC.
    const [before, after] = ["2026-06-01T21:30:00.000Z", "2026-06-01T22:30:00.000Z"];
    expect(shiftRecurrenceRule(rule({ byWeekDay: [1] }), before, after)).toBe(rule({ byWeekDay: [1] }));
    const zoned = { timezone: "Europe/Amsterdam" };
    expect(JSON.parse(shiftRecurrenceRule(rule({ byWeekDay: [1], ...zoned }), before, after)).byWeekDay).toEqual([2]);
  });

  it("leaves a rule it cannot read alone", () => {
    expect(shiftRecurrenceRule("FREQ=WEEKLY", monday, tuesday)).toBe("FREQ=WEEKLY");
  });
});
