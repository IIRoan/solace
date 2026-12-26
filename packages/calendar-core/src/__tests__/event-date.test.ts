import { describe, expect, it } from "@jest/globals";
import { pickerDateToAllDayUtcRange } from "../timezone";
import {
  eventOverlapsCalendarDay,
  formatEventDayLine,
  formatEventSpanLabel,
  formatPickerDate,
  getEventCalendarDate,
  getEventPickerDateRange,
  getTimedTimelineEventsForDay,
} from "../event-date";

const timezone = "Europe/Amsterdam";
const friday = new Date(2026, 5, 19);
const saturday = new Date(2026, 5, 13);

describe("formatPickerDate", () => {
  it("formats picker calendar days without timezone conversion", () => {
    expect(formatPickerDate(new Date(2026, 5, 13), "EEEE, MMMM d, yyyy")).toBe(
      "Saturday, June 13, 2026",
    );
  });
});

describe("getEventCalendarDate", () => {
  const allDay = { allDay: true, timezone: "UTC", start: "2027-01-01T00:00:00Z", end: "2027-01-02T00:00:00Z" };
  const lateCall = { start: "2027-01-01T23:30:00Z", end: "2027-01-02T00:30:00Z" };

  it.each([
    ["an all-day event west of UTC", allDay, "America/New_York", "2027-01-01T17:00:00.000Z"],
    ["an all-day event east of UTC", allDay, "Asia/Tokyo", "2027-01-01T03:00:00.000Z"],
    ["a timed event by the viewer's own day", lateCall, timezone, "2027-01-02T11:00:00.000Z"],
  ])("places %s", (_name, event, zone, noon) => {
    expect(getEventCalendarDate(event, zone).toISOString()).toBe(noon);
  });
});

describe("formatEventDayLine", () => {
  it("writes out a single day without shifting it", () => {
    expect(formatEventDayLine(saturday, saturday, friday)).toBe("Saturday 13 June");
  });

  it("shortens both ends of a longer event", () => {
    expect(formatEventDayLine(friday, new Date(2026, 5, 21), friday)).toBe(
      "Fri 19 Jun – Sun 21 Jun",
    );
  });

  it("adds the year only outside the current one", () => {
    expect(formatEventDayLine(friday, friday, new Date(2027, 0, 1))).toBe(
      "Friday 19 June 2026",
    );
    expect(
      formatEventDayLine(new Date(2026, 11, 31), new Date(2027, 0, 1), friday),
    ).toBe("Thu 31 Dec – Fri 1 Jan 2027");
  });
});

describe("formatEventSpanLabel", () => {
  it("returns a single day for same-day events", () => {
    expect(
      formatEventSpanLabel(
        {
          start: "2026-08-26T05:45:00.000Z",
          end: "2026-08-26T06:45:00.000Z",
          allDay: false,
        },
        timezone,
      ),
    ).toBe("Aug 26");
  });

  it("returns a date-to-date label for timed multi-day events", () => {
    expect(
      formatEventSpanLabel(
        {
          start: "2026-08-26T05:45:00.000Z",
          end: "2026-08-28T06:45:00.000Z",
          allDay: false,
        },
        timezone,
      ),
    ).toBe("Aug 26 – Aug 28");
  });

  it("uses inclusive picker days for all-day spans", () => {
    expect(
      formatEventSpanLabel(
        {
          start: "2026-08-26T00:00:00.000Z",
          end: "2026-08-29T00:00:00.000Z",
          allDay: true,
        },
        timezone,
      ),
    ).toBe("Aug 26 – Aug 28");
  });

  it("includes years when the span crosses a year boundary", () => {
    expect(
      formatEventSpanLabel(
        {
          start: "2026-12-30T10:00:00.000Z",
          end: "2027-01-02T08:00:00.000Z",
          allDay: false,
        },
        timezone,
      ),
    ).toBe("Dec 30, 2026 – Jan 2, 2027");
  });
});

describe("getEventPickerDateRange", () => {
  it("maps timed instants to zoned picker days", () => {
    const { startDate, endDate } = getEventPickerDateRange(
      {
        start: "2026-06-16T22:30:00.000Z",
        end: "2026-06-16T23:30:00.000Z",
        allDay: false,
      },
      timezone,
    );

    expect(startDate).toEqual(new Date(2026, 5, 17));
    expect(endDate).toEqual(new Date(2026, 5, 17));
  });

  it("uses inclusive days for all-day events stored at UTC midnight", () => {
    const { startDate, endDate } = getEventPickerDateRange(
      {
        start: "2026-06-19T00:00:00.000Z",
        end: "2026-06-20T00:00:00.000Z",
        allDay: true,
      },
      timezone,
    );

    expect(startDate).toEqual(friday);
    expect(endDate).toEqual(friday);
  });

  it("uses inclusive days for all-day events from pickerDateToAllDayUtcRange", () => {
    const range = pickerDateToAllDayUtcRange(saturday, saturday, timezone);
    const { startDate, endDate } = getEventPickerDateRange(
      {
        start: range.start,
        end: range.end,
        allDay: true,
      },
      timezone,
    );

    expect(startDate).toEqual(saturday);
    expect(endDate).toEqual(saturday);
  });

  it("spans inclusive picker days for multi-day all-day events", () => {
    const { startDate, endDate } = getEventPickerDateRange(
      {
        start: "2026-06-19T22:00:00.000Z",
        end: "2026-06-22T22:00:00.000Z",
        allDay: true,
      },
      timezone,
    );

    expect(startDate).toEqual(new Date(2026, 5, 20));
    expect(endDate).toEqual(new Date(2026, 5, 22));
  });
});

describe("eventOverlapsCalendarDay", () => {
  const fridayAllDayUtc = {
    start: "2026-06-19T00:00:00.000Z",
    end: "2026-06-20T00:00:00.000Z",
    allDay: true,
  };

  it("includes all-day events only on their inclusive days", () => {
    expect(eventOverlapsCalendarDay(fridayAllDayUtc, friday, timezone)).toBe(
      true,
    );
    expect(
      eventOverlapsCalendarDay(fridayAllDayUtc, new Date(2026, 5, 20), timezone),
    ).toBe(false);
  });

  it("uses timed overlap semantics when allDay is false", () => {
    const pseudoAllDay = {
      start: "2026-06-19T00:00:00.000Z",
      end: "2026-06-20T00:00:00.000Z",
      allDay: false,
    };

    expect(
      eventOverlapsCalendarDay(
        pseudoAllDay,
        new Date(2026, 5, 20),
        timezone,
      ),
    ).toBe(true);
    expect(
      eventOverlapsCalendarDay(fridayAllDayUtc, new Date(2026, 5, 20), timezone),
    ).toBe(false);
  });
});

describe("getTimedTimelineEventsForDay", () => {
  const fridayAllDay = {
    id: "all-day",
    start: "2026-06-19T00:00:00.000Z",
    end: "2026-06-20T00:00:00.000Z",
    allDay: true,
  };

  const saturdayTimed = {
    id: "timed",
    start: "2026-06-13T08:00:00.000Z",
    end: "2026-06-13T09:00:00.000Z",
    allDay: false,
  };

  const overnight = {
    id: "overnight",
    start: "2026-06-16T21:00:00.000Z",
    end: "2026-06-16T23:00:00.000Z",
    allDay: false,
  };

  it("excludes all-day events from the hourly timeline", () => {
    expect(
      getTimedTimelineEventsForDay([fridayAllDay], friday, timezone).map(
        (event) => event.id,
      ),
    ).toEqual([]);
  });

  it("includes timed events that overlap the calendar day", () => {
    expect(
      getTimedTimelineEventsForDay([saturdayTimed], saturday, timezone).map(
        (event) => event.id,
      ),
    ).toEqual(["timed"]);
  });

  it.each(["2026-06-16T22:00:00.000Z", "2026-06-17T07:00:00.000Z"])(
    "shows an event without length at %s on its own day only",
    (at) => {
      const deadline = { id: "deadline", start: at, end: at, allDay: false };
      const days = [16, 17, 18].map((day) => new Date(2026, 5, day));
      expect(days.map((day) => getTimedTimelineEventsForDay([deadline], day, timezone).length)).toEqual([0, 1, 0]);
      expect(days.map((day) => eventOverlapsCalendarDay(deadline, day, timezone))).toEqual([false, true, false]);
    },
  );

  it("optionally excludes multi-day timed events", () => {
    expect(
      getTimedTimelineEventsForDay([overnight], new Date(2026, 5, 17), timezone, {
        excludeMultiDay: true,
      }).map((event) => event.id),
    ).toEqual([]);

    expect(
      getTimedTimelineEventsForDay([overnight], new Date(2026, 5, 17), timezone).map(
        (event) => event.id,
      ),
    ).toEqual(["overnight"]);
  });
});

describe("create-to-view round trip", () => {
  it("preserves Saturday when saving and reloading an all-day event", () => {
    const range = pickerDateToAllDayUtcRange(saturday, saturday, timezone);
    const stored = {
      start: range.start,
      end: range.end,
      allDay: true,
    };

    const pickerRange = getEventPickerDateRange(stored, timezone);
    const line = formatEventDayLine(
      pickerRange.startDate,
      pickerRange.endDate,
      saturday,
    );

    expect(pickerRange.startDate).toEqual(saturday);
    expect(pickerRange.endDate).toEqual(saturday);
    expect(line).toBe("Saturday 13 June");
  });
});
