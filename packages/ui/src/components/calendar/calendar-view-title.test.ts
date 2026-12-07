import { describe, expect, it } from "@jest/globals";

import { getCalendarViewTitle } from "./calendar-view-title";
import type { CalendarView } from "./types";

const now = new Date("2026-12-03T12:00:00Z");
const title = (view: CalendarView, currentDate: string, compact = false) =>
  getCalendarViewTitle({
    compact,
    currentDate: new Date(currentDate),
    now,
    timezone: "Europe/Amsterdam",
    view,
    weekStartDay: 1,
  });

describe("getCalendarViewTitle", () => {
  it.each<[CalendarView, string, string]>([
    ["day", "2026-12-03T12:00:00Z", "Thursday 3 December"],
    ["3day", "2026-12-03T12:00:00Z", "2 – 4 Dec"],
    ["week", "2026-12-03T12:00:00Z", "30 Nov – 6 Dec"],
    ["month", "2026-12-03T12:00:00Z", "December 2026"],
    ["agenda", "2026-12-03T12:00:00Z", "3 Dec – 1 Jan 2027"],
    ["day", "2025-12-03T12:00:00Z", "Wednesday 3 December 2025"],
  ])("%s at %s reads %s", (view, date, expected) => {
    expect(title(view, date)).toBe(expected);
  });

  it("names the account's day, not the device's", () => {
    expect(title("day", "2026-12-03T23:30:00Z")).toBe("Friday 4 December");
  });

  it("shortens for the phone bar and keeps the year of a period that starts in another one", () => {
    expect(title("day", "2026-12-03T12:00:00Z", true)).toBe("Thu 3 Dec");
    expect(title("agenda", "2026-12-03T12:00:00Z", true)).toBe("3 Dec – 1 Jan");
    expect(title("week", "2027-06-03T12:00:00Z", true)).toBe("31 May – 6 Jun 2027");
  });
});
