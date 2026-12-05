import { expect, it } from "@jest/globals";

import { formatChipTime } from "./event-time-label";

it.each([
  ["2026-12-03T17:00:00Z", "24h", "18:00"],
  ["2026-12-03T17:30:00Z", "24h", "18:30"],
  ["2026-12-03T17:00:00Z", "12h", "6pm"],
  ["2026-12-03T17:30:00Z", "12h", "6:30pm"],
  ["2026-12-02T23:00:00Z", "12h", "12am"],
] as const)("%s on a %s clock reads %s", (instant, timeFormat, label) => {
  expect(formatChipTime(new Date(instant), timeFormat, "Europe/Amsterdam")).toBe(label);
});
