import { parseWorkingDays } from "@workspace/calendar-core";
import { formatWorkingDaysLabel, serializeWorkingDays } from "./settings-working-days";

it("round trips a sorted work week through the calendar parser", () => {
  const saved = serializeWorkingDays(new Set([3, 5, 1, 4, 2]));
  expect(saved).toBe("[1,2,3,4,5]");
  expect(formatWorkingDaysLabel(new Set(parseWorkingDays(saved)))).toBe("Mon – Fri");
});

it("keeps an empty selection distinct from the default", () => {
  const saved = serializeWorkingDays(new Set());
  expect(formatWorkingDaysLabel(new Set(parseWorkingDays(saved)))).toBe("None");
});
