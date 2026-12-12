import { describe, expect, it } from "@jest/globals";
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
