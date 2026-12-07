import { describe, expect, it } from "@jest/globals";

import { validateEventForm } from "@/components/command-palette/event-utils";
import { formatTimeForInput } from "@/components/command-palette/time-utils";

describe("command palette timezone UX", () => {
  const timezone = "Europe/Amsterdam";

  it("formats event time inputs from the configured timezone, not device local time", () => {
    const instant = new Date("2026-06-16T22:30:00.000Z");

    expect(formatTimeForInput(instant, timezone)).toBe("00:30");
  });

  it("rejects timed events whose end wall clock is before the start wall clock", () => {
    const startDate = new Date(2026, 5, 16);
    const endDate = new Date(2026, 5, 16);

    expect(
      validateEventForm(
        "Planning",
        "calendar-1",
        startDate,
        endDate,
        false,
        "14:00",
        "13:00",
        timezone,
      ),
    ).toBe("End date cannot be before start date");
  });

  it("accepts timed events when start and end are valid in the configured timezone", () => {
    const startDate = new Date(2026, 5, 16);
    const endDate = new Date(2026, 5, 16);

    expect(
      validateEventForm(
        "Planning",
        "calendar-1",
        startDate,
        endDate,
        false,
        "09:00",
        "10:00",
        timezone,
      ),
    ).toBeNull();
  });

  it("validates all-day ranges using inclusive picker days in the configured timezone", () => {
    expect(
      validateEventForm(
        "Retreat",
        "calendar-1",
        new Date(2026, 5, 18),
        new Date(2026, 5, 16),
        true,
        "00:00",
        "00:00",
        timezone,
      ),
    ).toBe("End date cannot be before start date");

    expect(
      validateEventForm(
        "Retreat",
        "calendar-1",
        new Date(2026, 5, 16),
        new Date(2026, 5, 18),
        true,
        "00:00",
        "00:00",
        timezone,
      ),
    ).toBeNull();
  });
});
