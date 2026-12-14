import { describe, expect, it, jest } from "@jest/globals";
import recurrenceCases from "./recurrence-cases.json";
import { RecurrenceEngine } from "./recurrence";

/** Expansion cases the API's Rust engine reads too (`apps/backend/src/events/recurrence.rs`). */
interface RecurrenceCase {
  name: string;
  start: string;
  rule: unknown;
  rangeStart: string;
  rangeEnd: string;
  exceptions?: string[];
  dates: string[];
}

const cases: RecurrenceCase[] = recurrenceCases;

function expand(recurrence: string, start: string, rangeStart: string, rangeEnd: string, exceptions: string[] = []) {
  return RecurrenceEngine.generateInstances(
    { id: "event", start: new Date(start), end: new Date(start), recurrence },
    new Date(rangeStart),
    new Date(rangeEnd),
    exceptions.map((date) => ({ exceptionDate: new Date(date), type: "deleted" as const })),
  );
}

describe("RecurrenceEngine", () => {
  it.each(cases)("$name", ({ start, rule, rangeStart, rangeEnd, exceptions, dates }) => {
    const began = Date.now();
    const instances = expand(JSON.stringify(rule), start, rangeStart, rangeEnd, exceptions);
    expect(Date.now() - began).toBeLessThan(1000);
    expect(instances.map(({ date }) => date.toISOString())).toEqual(dates);
    expect(instances.filter(({ date, isOriginal }) => isOriginal !== (date.toISOString() === start))).toEqual([]);
  });

  it.each(["monthly", "yearly"])("stops pre-counting an exhausted %s rule", (frequency) => {
    for (const count of [1, 2, 31, 32, 1000]) {
      const calendarDays = jest.spyOn(Date.prototype, "setUTCFullYear");
      try {
        expect(expand(
          JSON.stringify({ frequency, interval: 1, count, byMonthDay: Array.from({ length: 31 }, (_, i) => i + 1), byMonth: [1] }),
          "1600-01-01T09:00:00.000Z",
          "2027-01-01T00:00:00.000Z",
          "2027-02-01T00:00:00.000Z",
        )).toEqual([]);
        expect(calendarDays.mock.calls.length).toBeLessThanOrEqual(Math.ceil(count / 28) + 1);
      } finally {
        calendarDays.mockRestore();
      }
    }
  });

  it("pre-counts at most one calendar cycle for an unexhausted rule", () => {
    const calendarDays = jest.spyOn(Date.prototype, "setUTCFullYear");
    try {
      const instances = expand(
        JSON.stringify({ frequency: "monthly", interval: 1, count: 10000, byMonthDay: [1] }),
        "1600-01-01T09:00:00.000Z",
        "2399-12-01T00:00:00.000Z",
        "2399-12-02T00:00:00.000Z",
      );
      expect(instances.map(({ date }) => date.toISOString())).toEqual(["2399-12-01T09:00:00.000Z"]);
      expect(calendarDays.mock.calls.length).toBeLessThanOrEqual(4805);
    } finally {
      calendarDays.mockRestore();
    }
  });

  it("refuses a hostile rule at once", () => {
    const hostile = JSON.stringify({ frequency: "weekly", interval: 2_000_000, byWeekDay: [7] });
    const began = Date.now();
    expect(RecurrenceEngine.parseRecurrenceRule(hostile)).toBeNull();
    expect(expand(hostile, "2027-01-04T09:00:00.000Z", "2027-01-01T00:00:00.000Z", "2099-12-31T00:00:00.000Z")).toEqual([]);
    expect(Date.now() - began).toBeLessThan(10);
  });

  it("reads whole intervals of 1 to 999 and list members in range only", () => {
    for (const refused of [
      { frequency: "daily", interval: 0 },
      { frequency: "daily", interval: 1000 },
      { frequency: "daily", interval: 1.5 },
      { frequency: "daily", interval: "1" },
      { frequency: "weekly", interval: 1, byWeekDay: [7] },
      { frequency: "weekly", interval: 1, byWeekDay: ["1"] },
      { frequency: "weekly", interval: 1, byWeekDay: 3 },
      { frequency: "monthly", interval: 1, byMonthDay: [0] },
      { frequency: "yearly", interval: 1, byMonth: [13] },
    ]) {
      expect(RecurrenceEngine.parseRecurrenceRule(JSON.stringify(refused))).toBeNull();
    }
    expect(
      RecurrenceEngine.parseRecurrenceRule(
        JSON.stringify({ frequency: "weekly", interval: 999, byWeekDay: [0, 6], byMonth: null }),
      ),
    ).toEqual({ frequency: "weekly", interval: 999, byWeekDay: [0, 6], byMonth: null });
  });
});
