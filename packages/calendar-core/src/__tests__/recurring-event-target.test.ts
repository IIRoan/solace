import { RecurrenceEngine } from "@workspace/calendar-ics/recurrence";
import {
  isFirstOccurrence,
  isRecurringSeriesMember,
  isSeriesEditReversible,
  occurrenceOfSeries,
  resolveRecurringEventTarget,
  landsWithSeries,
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
    const half = { id: "half", parentEventId: "series-1", recurrence: "FREQ=WEEKLY" };
    expect(isRecurringSeriesMember(half, "series-1")).toBe(false);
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

  describe("from an occurrence that differs from the others", () => {
    const series = { start: "2026-06-01T09:00:00.000Z", end: "2026-06-01T09:30:00.000Z" };
    const occurrence = { start: "2026-06-09T14:00:00.000Z", end: "2026-06-09T16:00:00.000Z" };

    it("keeps the series' own length when it only moved, and adds what it grew", () => {
      const next = { start: "2026-06-09T15:00:00.000Z", end: "2026-06-09T17:00:00.000Z" };
      expect(shiftRecurringSeriesTimes({ series, occurrence, next })).toEqual({
        start: "2026-06-01T10:00:00.000Z",
        end: "2026-06-01T10:30:00.000Z",
      });
      const longer = { start: occurrence.start, end: "2026-06-09T16:45:00.000Z" };
      expect(shiftRecurringSeriesTimes({ series, occurrence, next: longer })).toEqual({ end: "2026-06-01T10:15:00.000Z" });
    });

    it("never ends the series before it starts when it shrinks by more than the others last", () => {
      const shorter = { start: occurrence.start, end: "2026-06-09T14:45:00.000Z" };
      expect(shiftRecurringSeriesTimes({ series, occurrence, next: shorter })).toEqual({ end: "2026-06-01T09:45:00.000Z" });
    });

    it("gives the series whole days when it was made all-day", () => {
      const allDay = { start: "2026-06-09T00:00:00.000Z", end: "2026-06-10T00:00:00.000Z" };
      expect(
        shiftRecurringSeriesTimes({ series, occurrence, next: allDay, timezone: "UTC", retimed: true }),
      ).toEqual({ start: "2026-06-01T00:00:00.000Z", end: "2026-06-02T00:00:00.000Z" });
    });
  });
});

describe("isSeriesEditReversible", () => {
  const generated = {
    id: "series-1_2026-06-08T09:00:00.000Z",
    parentEventId: "series-1",
    start: "2026-06-08T09:00:00.000Z",
    end: "2026-06-08T10:00:00.000Z",
    allDay: false,
  };
  const detached = { ...generated, id: "exception-1" };
  const shorter = { end: "2026-06-08T09:30:00.000Z" };

  it("tells whether the others can be put back through this occurrence", () => {
    expect(isSeriesEditReversible(generated, shorter)).toBe(true);
    expect(isSeriesEditReversible(generated, { allDay: true })).toBe(true);
    expect(isSeriesEditReversible(detached, { start: "2026-06-08T11:00:00.000Z", end: "2026-06-08T12:00:00.000Z", allDay: false })).toBe(true);
    expect(isSeriesEditReversible(detached, shorter)).toBe(false);
    expect(isSeriesEditReversible(detached, { allDay: true })).toBe(false);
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

describe("isFirstOccurrence", () => {
  const series = { id: "series-1", start, recurrence: JSON.stringify({ frequency: "daily", interval: 1 }) };
  it.each([
    ["the series itself", series, true],
    ["a later occurrence", { ...series, id: "series-1_2026-06-04T09:00:00.000Z", parentEventId: "series-1", isRecurringInstance: true }, false],
    ["an occurrence with a row of its own", { ...series, id: "own", recurrence: null, parentEventId: "series-1" }, false],
    ["an event that does not repeat", { ...series, recurrence: null }, false],
  ])("answers for %s", (_name, event, first) => {
    expect(isFirstOccurrence(event)).toBe(first);
  });
});

describe("shiftRecurrenceRule", () => {
  const rule = (fields: object) => JSON.stringify({ frequency: "weekly", interval: 1, ...fields });
  const monday = "2026-06-01T09:00:00.000Z";
  const tuesday = "2026-06-02T09:00:00.000Z";
  const shifted = (before: string, to: string, from = monday) => JSON.parse(shiftRecurrenceRule(before, from, to) ?? "null");

  it.each([
    ["the weekday", { byWeekDay: [1] }, tuesday, { byWeekDay: [2] }],
    ["every weekday", { byWeekDay: [1, 3, 6] }, tuesday, { byWeekDay: [2, 4, 0] }],
    ["the weekday backwards", { byWeekDay: [1] }, "2026-05-30T09:00:00.000Z", { byWeekDay: [6] }],
    ["several days of every second week", { interval: 2, byWeekDay: [1, 5] }, tuesday, { interval: 2, byWeekDay: [2, 6] }],
    ["several days of the month", { frequency: "monthly", byMonthDay: [1, 15] }, tuesday, { frequency: "monthly", byMonthDay: [2, 16] }],
    ["the last day", { until: "2026-06-29T23:59:59.000Z" }, tuesday, { until: "2026-06-30T23:59:59.000Z" }],
    ["an end at the last start", { until: "2026-06-29T09:00:00.000Z" }, "2026-06-01T15:00:00.000Z", { until: "2026-06-29T15:00:00.000Z" }],
    ["the day of the month", { frequency: "monthly", byMonthDay: [1] }, "2026-06-05T09:00:00.000Z", { frequency: "monthly", byMonthDay: [5] }],
    ["the date of the year", { frequency: "yearly", byMonthDay: [1], byMonth: [6] }, "2026-05-31T09:00:00.000Z", { frequency: "yearly", byMonthDay: [31], byMonth: [5] }],
  ])("moves %s with the first day", (_name, before, to, after) => {
    expect(shifted(rule(before), to)).toEqual(JSON.parse(rule(after)));
  });

  it.each([
    ["the same day", { byWeekDay: [1] }, "2026-06-01T15:00:00.000Z"],
    ["a rule that names no day", {}, tuesday],
    ["an end that still counts its last day", { until: "2026-06-29T23:59:59.000Z" }, "2026-06-01T15:00:00.000Z"],
  ])("keeps the rule for %s", (_name, fields, to) => {
    expect(shifted(rule(fields), to)).toEqual(JSON.parse(rule(fields)));
  });

  it("counts days in the zone the rule is read in", () => {
    // 23:30 to 00:30 in Amsterdam crosses midnight there but not in UTC.
    const [before, after] = ["2026-06-01T21:30:00.000Z", "2026-06-01T22:30:00.000Z"];
    expect(shiftRecurrenceRule(rule({ byWeekDay: [1] }), before, after)).toBe(rule({ byWeekDay: [1] }));
    const zoned = { timezone: "Europe/Amsterdam" };
    expect(shifted(rule({ byWeekDay: [1], ...zoned }), after, before).byWeekDay).toEqual([2]);
  });

  it.each([
    ["one day of every second week into the next", { interval: 2, byWeekDay: [1, 5] }, "2026-06-04T09:00:00.000Z"],
    ["a date past the end of some months", { frequency: "monthly", byMonthDay: [1, 28] }, tuesday],
    ["several dates to another month", { frequency: "monthly", byMonthDay: [1, 15] }, "2026-05-31T09:00:00.000Z"],
  ])("says so when the move would take %s", (_name, fields, to) => {
    expect(shiftRecurrenceRule(rule(fields), monday, to)).toBeNull();
  });

  it.each([
    ["the 31st to the 30th", { frequency: "monthly", until: "2027-02-28T23:59:59.000Z" }, "2027-01-31", "2027-01-30", "2027-02-28T23:59:59.000Z"],
    ["the 28th to the 29th", { frequency: "monthly", until: "2027-02-27T23:59:59.000Z" }, "2027-01-28", "2027-01-29", "2027-02-27T23:59:59.000Z"],
    ["the named 31st to the 30th", { frequency: "monthly", byMonthDay: [31], until: "2027-02-28T23:59:59.000Z" }, "2027-01-31", "2027-01-30", "2027-02-28T23:59:59.000Z"],
    ["the 31st to the 30th, ending at a start", { frequency: "monthly", until: "2027-02-28T09:00:00.000Z" }, "2027-01-31", "2027-01-30", "2027-02-28T09:00:00.000Z"],
    ["a leap day to the day before", { frequency: "yearly", until: "2029-02-28T23:59:59.000Z" }, "2028-02-29", "2028-02-28", "2029-02-28T23:59:59.000Z"],
  ])("keeps the last occurrence of a series moved from %s", (_name, fields, from, to, until) => {
    const at = (day: string) => `${day}T09:00:00.000Z`;
    expect(shifted(rule(fields), at(to), at(from)).until).toBe(until);
  });

  it("never adds or drops an occurrence of a series that ends on a date", () => {
    const starts = (recurrence: string, start: Date) =>
      RecurrenceEngine.generateInstances({ id: "s", start, end: start, recurrence }, start, new Date("2040-01-01T00:00:00.000Z")).length;
    const day = 86_400_000;
    for (const fields of [{ frequency: "monthly" }, { frequency: "monthly", interval: 2 }, { frequency: "yearly", byMonth: [1, 2] }]) {
      for (const first of ["2027-01-28", "2027-01-31", "2028-02-29"]) {
        for (let last = 0; last < 40; last += 1) {
          for (const days of [-3, -1, 1, 2]) {
            const from = new Date(`${first}T09:00:00.000Z`);
            const to = new Date(from.getTime() + days * day);
            const until = new Date(from.getTime() + (last * 19 + 0.3) * day).toISOString();
            const before = rule({ ...fields, timezone: "America/New_York", until });
            const after = shiftRecurrenceRule(before, from, to);
            if (after === null) continue;
            expect([before, days, starts(after, to)]).toEqual([before, days, starts(before, from)]);
          }
        }
      }
    }
  });

  describe("for the half that begins at a shorter month's last day", () => {
    const at = (day: string) => `${day}T09:00:00.000Z`;
    const occurrences = (recurrence: string, first: string) => {
      const start = new Date(at(first));
      return RecurrenceEngine.generateInstances({ id: "s", start, end: start, recurrence }, start, new Date("2032-12-31T00:00:00.000Z"))
        .map(({ date }) => date.toISOString().slice(0, 10));
    };

    it.each([
      ["monthly", "2027-01-31", "2027-02-28", "2027-03-28T23:59:59.000Z"],
      ["monthly", "2027-01-30", "2027-02-28", "2027-05-29T23:59:59.000Z"],
      ["yearly", "2028-02-29", "2029-02-28", "2032-02-28T23:59:59.000Z"],
    ])("keeps the days of a %s series from %s split at %s", (frequency, first, split, until) => {
      const before = rule({ frequency, until });
      const kept = shiftRecurrenceRule(before, at(split), at(split), at(first)) ?? "";
      expect(occurrences(kept, split)).toEqual(occurrences(before, first).filter((day) => day >= split));
    });

    it("moves as many occurrences as there were", () => {
      const moved = shiftRecurrenceRule(rule({ frequency: "monthly", until: "2027-03-28T23:59:59.000Z" }), at("2027-02-28"), at("2027-02-27"), at("2027-01-31")) ?? "";
      expect(occurrences(moved, "2027-02-27")).toEqual(["2027-02-27"]);
    });

    it("counts only the occurrences the old half did not have", () => {
      const before = rule({ byWeekDay: [1], count: 5 });
      const moved = shiftRecurrenceRule(before, at("2027-01-18"), at("2027-01-19"), at("2027-01-04")) ?? "";
      expect(occurrences(moved, "2027-01-19")).toEqual(["2027-01-19", "2027-01-26", "2027-02-02"]);
      const whole = shiftRecurrenceRule(before, at("2027-01-04"), at("2027-01-05")) ?? "";
      expect(occurrences(whole, "2027-01-05")).toHaveLength(5);
    });

    it("leaves the rule alone when the half begins on the day the series names", () => {
      const before = rule({ frequency: "monthly", until: "2027-05-28T23:59:59.000Z" });
      expect(shiftRecurrenceRule(before, at("2027-03-31"), at("2027-03-31"), at("2027-01-31"))).toBe(before);
    });
  });

  it.each([
    ["the day moved", "monthly", "2027-01-27T01:30:00.000Z", "2027-01-28T01:30:00.000Z", "2027-03-27T02:00:00.000Z"],
    ["only the time moved", "daily", "2027-03-26T00:30:00.000Z", "2027-03-26T01:30:00.000Z", "2027-03-28T01:00:00.000Z"],
  ])("keeps a last occurrence at a time the clocks skip that day when %s", (_name, frequency, from, to, until) => {
    // Amsterdam skips 02:00 to 03:00 on 28 March 2027, so 02:30 comes at 03:30 there.
    const before = rule({ frequency, timezone: "Europe/Amsterdam", until });
    const after = shiftRecurrenceRule(before, from, to) ?? "";
    const count = (recurrence: string, start: Date) =>
      RecurrenceEngine.generateInstances({ id: "s", start, end: start, recurrence }, start, new Date("2028-01-01T00:00:00.000Z")).length;
    expect([count(before, new Date(from)), count(after, new Date(to))]).toEqual([3, 3]);
  });

  it.each([
    ["an all-day Monday", { byWeekDay: [1] }, "2026-06-01T00:00:00.000Z", "2026-05-31T22:00:00.000Z", { byWeekDay: [1] }],
    ["an all-day first of the month", { frequency: "monthly", byMonthDay: [1] }, "2026-06-01T00:00:00.000Z", "2026-05-31T22:00:00.000Z", { frequency: "monthly", byMonthDay: [1] }],
    ["the same instant on another day", { byWeekDay: [1] }, "2026-06-01T23:30:00.000Z", "2026-06-01T23:30:00.000Z", { byWeekDay: [2] }],
    ["the end of its last day", { until: "2026-06-29T23:59:59.000Z" }, "2026-06-01T00:00:00.000Z", "2026-05-31T22:00:00.000Z", { until: "2026-06-29T21:59:59.000Z" }],
  ])("takes %s along to another zone", (_name, before, from, to, after) => {
    const moved = shiftRecurrenceRule(rule({ ...before, timezone: "UTC" }), from, to, from, "Europe/Amsterdam");
    expect(JSON.parse(moved ?? "null")).toEqual(JSON.parse(rule({ ...after, timezone: "Europe/Amsterdam" })));
  });

  it("leaves a rule it cannot read alone", () => {
    expect(shiftRecurrenceRule("FREQ=WEEKLY", monday, tuesday)).toBe("FREQ=WEEKLY");
  });
});

describe("landsWithSeries", () => {
  const monthly = JSON.stringify({ frequency: "monthly", interval: 1 });
  const yearly = JSON.stringify({ frequency: "yearly", interval: 1 });
  const at = (day: string, time = "09:00") => `${day}T${time}:00.000Z`;

  it.each([
    ["within the month", monthly, "2026-02-20", "2026-03-15", "2026-03-20", true],
    ["past the end of a longer month", monthly, "2026-03-04", "2026-03-15", "2026-04-01", false],
    ["over a leap day", yearly, "2024-02-29", "2026-02-20", "2026-03-01", false],
    ["every week", JSON.stringify({ frequency: "weekly", interval: 1 }), "2026-03-04", "2026-03-15", "2026-04-01", true],
  ])("knows a move %s", (_name, rule, series, from, to, lands) => {
    expect(landsWithSeries(rule, at(series), at(from), at(to))).toBe(lands);
  });

  it("lets the last day of a shorter month change its time", () => {
    expect(landsWithSeries(monthly, at("2026-01-31", "11:00"), at("2026-02-28"), at("2026-02-28", "11:00"))).toBe(true);
  });
});
