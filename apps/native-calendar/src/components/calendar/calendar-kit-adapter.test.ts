import type { DecoratedCalendarEvent } from "@workspace/calendar-core";
import {
  pickerDateToAllDayUtcRange,
  wallClockToUtc,
} from "@workspace/calendar-core";
import {
  KIT_NUMBER_OF_DAYS,
  fromKitPageDate,
  kitBackgroundToCreateSlot,
  kitCreatedRangeToInstants,
  kitDropToEventMove,
  kitDropToVisibleDate,
  kitScrollByDay,
  parseKitVisibleDate,
  preserveDroppedEventDuration,
  shouldCommitDragVisibleDate,
  shouldSyncTimelineDate,
  timelineScrollHour,
  toKitDayShadeRegions,
  toKitEvent,
  toKitFirstDay,
  toKitHourFormat,
  toKitHourWidth,
  toKitInitialDate,
  toKitPageDate,
} from "./calendar-kit-adapter";

const TIMEZONE = "Europe/Amsterdam";

function makeEvent(
  overrides: Partial<DecoratedCalendarEvent> = {},
): DecoratedCalendarEvent {
  const start = overrides.start ?? wallClockToUtc(new Date(2026, 7, 18), 9, 0, TIMEZONE);
  const end = overrides.end ?? wallClockToUtc(new Date(2026, 7, 18), 10, 0, TIMEZONE);

  return {
    id: "evt-1",
    title: "Focus",
    start,
    end,
    calendarId: "cal-1",
    userId: "user-1",
    createdAt: new Date("2026-08-01T00:00:00.000Z"),
    updatedAt: new Date("2026-08-01T00:00:00.000Z"),
    ...overrides,
  } as DecoratedCalendarEvent;
}

describe("toKitFirstDay", () => {
  it("maps Sunday (0) to Luxon weekday 7", () => {
    expect(toKitFirstDay(0)).toBe(7);
  });

  it("maps Monday (1) to Luxon weekday 1", () => {
    expect(toKitFirstDay(1)).toBe(1);
  });

  it("maps Saturday (6) to Luxon weekday 6", () => {
    expect(toKitFirstDay(6)).toBe(6);
  });
});

describe("kit view mapping", () => {
  it("uses 1/3/7 columns for day, 3-day, and week", () => {
    expect(KIT_NUMBER_OF_DAYS.day).toBe(1);
    expect(KIT_NUMBER_OF_DAYS["3day"]).toBe(3);
    expect(KIT_NUMBER_OF_DAYS.week).toBe(7);
  });

  it("pages only the week view, since the kit snaps paged 3-day windows to weeks", () => {
    expect(kitScrollByDay("day")).toBe(true);
    expect(kitScrollByDay("3day")).toBe(true);
    expect(kitScrollByDay("week")).toBe(false);
  });

  it("starts the 3-day kit window on yesterday so the grid is centered", () => {
    const selected = new Date(2026, 7, 18);

    expect(toKitInitialDate(toKitPageDate("3day", selected))).toBe(
      "2026-08-17",
    );
    expect(toKitInitialDate(fromKitPageDate("3day", new Date(2026, 7, 17)))).toBe(
      "2026-08-18",
    );
    expect(toKitInitialDate(toKitPageDate("day", selected))).toBe("2026-08-18");
    expect(toKitInitialDate(toKitPageDate("week", selected))).toBe(
      "2026-08-18",
    );
  });
});

describe("toKitHourFormat", () => {
  it("matches the web week gutter in 12-hour mode", () => {
    expect(toKitHourFormat("12h")).toBe("h a");
  });

  it("uses HH:mm for 24-hour labels like 08:00", () => {
    expect(toKitHourFormat("24h")).toBe("HH:mm");
  });
});

describe("toKitHourWidth", () => {
  it("leaves room for 24-hour HH:mm labels after the hour tick", () => {
    expect(toKitHourWidth("24h")).toBe(52);
  });

  it("leaves room for 12-hour meridiem labels", () => {
    expect(toKitHourWidth("12h")).toBe(58);
  });
});

describe("toKitEvent", () => {
  it("keeps a timed Amsterdam 09:00 event as UTC ISO with the user timezone", () => {
    const start = wallClockToUtc(new Date(2026, 7, 18), 9, 0, TIMEZONE);
    const end = wallClockToUtc(new Date(2026, 7, 18), 10, 0, TIMEZONE);
    const kit = toKitEvent(makeEvent({ start, end }), TIMEZONE);

    expect(kit.start).toEqual({
      dateTime: start.toISOString(),
      timeZone: TIMEZONE,
    });
    expect(kit.end).toEqual({
      dateTime: end.toISOString(),
      timeZone: TIMEZONE,
    });
    expect(
      toKitInitialDate(parseKitVisibleDate(start.toISOString(), TIMEZONE)),
    ).toBe("2026-08-18");
  });

  it("converts exclusive all-day midnight end to an inclusive kit date", () => {
    const start = wallClockToUtc(new Date(2026, 7, 18), 0, 0, TIMEZONE);
    const end = wallClockToUtc(new Date(2026, 7, 19), 0, 0, TIMEZONE);
    const kit = toKitEvent(
      makeEvent({ start, end, allDay: true, title: "Holiday" }),
      TIMEZONE,
    );

    expect(kit.start).toEqual({ date: "2026-08-18" });
    expect(kit.end).toEqual({ date: "2026-08-18" });
  });

  it("keeps a multi-day all-day span inclusive on the last visible day", () => {
    const start = wallClockToUtc(new Date(2026, 7, 18), 0, 0, TIMEZONE);
    const end = wallClockToUtc(new Date(2026, 7, 21), 0, 0, TIMEZONE);
    const kit = toKitEvent(
      makeEvent({ start, end, allDay: true, title: "Trip" }),
      TIMEZONE,
    );

    expect(kit.start).toEqual({ date: "2026-08-18" });
    expect(kit.end).toEqual({ date: "2026-08-20" });
  });

  it.each([
    "America/Los_Angeles",
    "America/New_York",
    "UTC",
    "Asia/Tokyo",
    "Pacific/Kiritimati",
  ])(
    "keeps an all-day event saved in Amsterdam on its saved day when viewed in %s",
    (viewerTimezone) => {
      const { start, end } = pickerDateToAllDayUtcRange(
        new Date(2026, 7, 18),
        new Date(2026, 7, 18),
        TIMEZONE,
      );
      const kit = toKitEvent(
        makeEvent({ start, end, allDay: true, timezone: TIMEZONE }),
        viewerTimezone,
      );

      expect(kit.start).toEqual({ date: "2026-08-18" });
      expect(kit.end).toEqual({ date: "2026-08-18" });
    },
  );

  it("keeps a multi-day all-day event's span when viewed in another timezone", () => {
    const { start, end } = pickerDateToAllDayUtcRange(
      new Date(2026, 9, 24),
      new Date(2026, 9, 26),
      TIMEZONE,
    );
    const kit = toKitEvent(
      makeEvent({ start, end, allDay: true, timezone: TIMEZONE }),
      "America/Los_Angeles",
    );

    expect(kit.start).toEqual({ date: "2026-10-24" });
    expect(kit.end).toEqual({ date: "2026-10-26" });
  });

  it("puts timed events that cross a zoned calendar day on the all-day row", () => {
    const start = wallClockToUtc(new Date(2026, 7, 18), 22, 0, TIMEZONE);
    const end = wallClockToUtc(new Date(2026, 7, 19), 2, 0, TIMEZONE);
    const kit = toKitEvent(makeEvent({ start, end }), TIMEZONE);

    expect(kit.start).toEqual({ date: "2026-08-18" });
    expect(kit.end).toEqual({ date: "2026-08-19" });
  });

  it("marks owned events as editable and attendee invites as not", () => {
    expect(toKitEvent(makeEvent(), TIMEZONE).editable).toBe(true);
    expect(toKitEvent(makeEvent(), TIMEZONE).encryptionState).toBeUndefined();
    expect(
      toKitEvent(
        makeEvent({ encryptionState: "encrypted", title: "Standup" }),
        TIMEZONE,
      ),
    ).toMatchObject({
      title: "Standup",
      encryptionState: "encrypted",
    });
    expect(
      toKitEvent(
        makeEvent({
          isSynced: true,
        }),
        TIMEZONE,
      ).editable,
    ).toBe(false);
    expect(
      toKitEvent(
        makeEvent({
          participants: [
            {
              id: "p-1",
              eventId: "evt-1",
              userId: "user-1",
              email: "me@example.com",
              role: "attendee",
              status: "accepted",
            },
          ],
        }),
        TIMEZONE,
      ).editable,
    ).toBe(false);
  });
});

describe("kitDropToEventMove", () => {
  it("returns UTC start and end for an editable timed drop", () => {
    const start = wallClockToUtc(new Date(2026, 7, 18), 11, 0, TIMEZONE);
    const end = wallClockToUtc(new Date(2026, 7, 18), 12, 0, TIMEZONE);

    expect(
      kitDropToEventMove({
        id: "evt-1",
        editable: true,
        start: { dateTime: start.toISOString(), timeZone: TIMEZONE },
        end: { dateTime: end.toISOString(), timeZone: TIMEZONE },
      }),
    ).toEqual({
      eventId: "evt-1",
      start: start.toISOString(),
      end: end.toISOString(),
      resized: false,
    });
  });

  it("ignores drops for events the user cannot edit", () => {
    const start = wallClockToUtc(new Date(2026, 7, 18), 11, 0, TIMEZONE);
    const end = wallClockToUtc(new Date(2026, 7, 18), 12, 0, TIMEZONE);
    const dropped = {
      id: "evt-1",
      start: { dateTime: start.toISOString(), timeZone: TIMEZONE },
      end: { dateTime: end.toISOString(), timeZone: TIMEZONE },
    };

    expect(kitDropToEventMove({ ...dropped, editable: false })).toBeNull();
    expect(
      kitDropToEventMove(dropped, makeEvent({ isSynced: true })),
    ).toBeNull();
  });

  it("ignores all-day drops without dateTime", () => {
    expect(
      kitDropToEventMove({
        id: "evt-1",
        editable: true,
        start: { date: "2026-08-18" },
        end: { date: "2026-08-18" },
      }),
    ).toBeNull();
  });

  it("ignores a drop that did not change start or end", () => {
    const start = wallClockToUtc(new Date(2026, 7, 18), 9, 0, TIMEZONE);
    const end = wallClockToUtc(new Date(2026, 7, 18), 10, 0, TIMEZONE);
    const event = makeEvent({ start, end });

    expect(
      kitDropToEventMove(
        {
          id: "evt-1",
          editable: true,
          start: { dateTime: start.toISOString(), timeZone: TIMEZONE },
          end: { dateTime: end.toISOString(), timeZone: TIMEZONE },
        },
        event,
      ),
    ).toBeNull();
  });

  it("keeps the original duration when dragged onto the next week", () => {
    const start = wallClockToUtc(new Date(2026, 7, 14), 9, 0, TIMEZONE);
    const end = wallClockToUtc(new Date(2026, 7, 14), 10, 30, TIMEZONE);
    const nextWeekStart = wallClockToUtc(new Date(2026, 7, 17), 14, 0, TIMEZONE);
    const driftedEnd = wallClockToUtc(new Date(2026, 7, 17), 16, 0, TIMEZONE);
    const expectedEnd = wallClockToUtc(new Date(2026, 7, 17), 15, 30, TIMEZONE);

    expect(
      kitDropToEventMove(
        {
          id: "evt-1",
          editable: true,
          start: {
            dateTime: nextWeekStart.toISOString(),
            timeZone: TIMEZONE,
          },
          end: { dateTime: driftedEnd.toISOString(), timeZone: TIMEZONE },
        },
        makeEvent({ start, end }),
      ),
    ).toEqual({
      eventId: "evt-1",
      start: nextWeekStart.toISOString(),
      end: expectedEnd.toISOString(),
      resized: false,
    });
  });

  it("keeps duration when a 3-day window pages onto the following days", () => {
    const start = wallClockToUtc(new Date(2026, 7, 18), 16, 0, TIMEZONE);
    const end = wallClockToUtc(new Date(2026, 7, 18), 17, 0, TIMEZONE);
    const pagedStart = wallClockToUtc(new Date(2026, 7, 21), 9, 15, TIMEZONE);

    const move = kitDropToEventMove(
      {
        id: "evt-1",
        start: { dateTime: pagedStart.toISOString(), timeZone: TIMEZONE },
        end: {
          dateTime: wallClockToUtc(
            new Date(2026, 7, 21),
            11,
            0,
            TIMEZONE,
          ).toISOString(),
          timeZone: TIMEZONE,
        },
      },
      makeEvent({ start, end }),
    );

    expect(move?.start).toBe(pagedStart.toISOString());
    expect(
      new Date(move!.end).getTime() - new Date(move!.start).getTime(),
    ).toBe(end.getTime() - start.getTime());
  });

  it("moves one edge and keeps the other when a handle was dragged", () => {
    const at = (hour: number) => wallClockToUtc(new Date(2026, 7, 18), hour, 0, TIMEZONE).toISOString();
    const event = makeEvent();
    const drop = (edge: "top" | "bottom", start: string, end: string) =>
      kitDropToEventMove(
        {
          id: "evt-1",
          editable: true,
          start: { dateTime: start, timeZone: TIMEZONE },
          end: { dateTime: end, timeZone: TIMEZONE },
        },
        event,
        edge,
      );

    expect(drop("bottom", at(9), at(12))).toEqual({ eventId: "evt-1", start: at(9), end: at(12), resized: true });
    expect(drop("top", at(7), at(10))).toEqual({ eventId: "evt-1", start: at(7), end: at(10), resized: true });
    expect(drop("top", at(9), at(10))).toBeNull();
    // Across a clock change the kit shifts the end it was never asked to move.
    expect(drop("top", at(7), at(11))).toEqual({ eventId: "evt-1", start: at(7), end: at(10), resized: true });
    expect(drop("top", at(10), at(11))).toBeNull();
  });

  it("knows an event let go in place even though the kit writes the zone's offset", () => {
    const drop = (start: string, end: string) =>
      kitDropToEventMove(
        { id: "evt-1", start: { dateTime: start, timeZone: TIMEZONE }, end: { dateTime: end, timeZone: TIMEZONE } },
        makeEvent(),
      );
    expect(drop("2026-08-18T09:00:00.000+02:00", "2026-08-18T10:00:00.000+02:00")).toBeNull();
    expect(drop("2026-08-18T11:00:00.000+02:00", "2026-08-18T12:00:00.000+02:00")).toMatchObject({
      start: "2026-08-18T09:00:00.000Z",
      end: "2026-08-18T10:00:00.000Z",
    });
  });
});

describe("timelineScrollHour", () => {
  const now = wallClockToUtc(new Date(2026, 7, 18), 15, 30, TIMEZONE);
  const scroll = (view: "day" | "3day" | "week", selectedDate: Date, at = now) =>
    timelineScrollHour({ view, selectedDate, now: at, timezone: TIMEZONE, weekStartDay: 1 });

  it("opens just before now while today is on the grid", () => {
    expect(scroll("day", new Date(2026, 7, 18))).toBe(13.5);
    expect(scroll("3day", new Date(2026, 7, 19))).toBe(13.5);
    expect(scroll("week", new Date(2026, 7, 23))).toBe(13.5);
  });

  it("opens at the working morning on any other day", () => {
    expect(scroll("day", new Date(2026, 7, 19))).toBe(8);
    expect(scroll("3day", new Date(2026, 7, 20))).toBe(8);
    expect(scroll("week", new Date(2026, 7, 24))).toBe(8);
  });

  it("never scrolls above midnight", () => {
    const night = wallClockToUtc(new Date(2026, 7, 18), 0, 40, TIMEZONE);
    expect(scroll("day", new Date(2026, 7, 18), night)).toBe(0);
  });
});

describe("week-cross drag date sync", () => {
  it("does not sync the visible date while a drag is in progress", () => {
    expect(shouldSyncTimelineDate(true)).toBe(false);
    expect(shouldSyncTimelineDate(false)).toBe(true);
  });

  it("commits the destination day after a drop onto the next week", () => {
    const destination = parseKitVisibleDate(
      wallClockToUtc(new Date(2026, 7, 17), 14, 0, TIMEZONE).toISOString(),
      TIMEZONE,
    );

    expect(toKitInitialDate(destination)).toBe("2026-08-17");
    expect(shouldCommitDragVisibleDate(destination, "2026-08-14")).toBe(true);
    expect(shouldCommitDragVisibleDate(destination, "2026-08-17")).toBe(false);
  });

  it("reads the destination calendar day from a timed drop", () => {
    const start = wallClockToUtc(new Date(2026, 7, 17), 14, 0, TIMEZONE);
    const date = kitDropToVisibleDate(
      {
        id: "evt-1",
        start: { dateTime: start.toISOString(), timeZone: TIMEZONE },
        end: {
          dateTime: wallClockToUtc(
            new Date(2026, 7, 17),
            15,
            0,
            TIMEZONE,
          ).toISOString(),
          timeZone: TIMEZONE,
        },
      },
      TIMEZONE,
    );

    expect(date && toKitInitialDate(date)).toBe("2026-08-17");
  });

  it("preserves a 90-minute duration across a week boundary", () => {
    const originalStart = wallClockToUtc(new Date(2026, 7, 14), 9, 0, TIMEZONE);
    const originalEnd = wallClockToUtc(new Date(2026, 7, 14), 10, 30, TIMEZONE);
    const nextWeekStart = wallClockToUtc(new Date(2026, 7, 17), 11, 0, TIMEZONE);

    expect(
      preserveDroppedEventDuration(
        nextWeekStart.toISOString(),
        originalStart,
        originalEnd,
      ),
    ).toBe(wallClockToUtc(new Date(2026, 7, 17), 12, 30, TIMEZONE).toISOString());
  });
});

describe("kitBackgroundToCreateSlot", () => {
  it("uses the zoned hour from a timed background press, not device getHours", () => {
    const start = wallClockToUtc(new Date(2026, 7, 18), 9, 0, TIMEZONE);
    expect(
      kitBackgroundToCreateSlot({ dateTime: start.toISOString() }, TIMEZONE),
    ).toEqual({ date: "2026-08-18", hour: "9" });
  });

  it("opens create at midnight for an all-day background press", () => {
    expect(
      kitBackgroundToCreateSlot({ date: "2026-08-18" }, TIMEZONE),
    ).toEqual({ date: "2026-08-18", hour: "0" });
  });

  it("reads the kit's UTC all-day press as the user-timezone day", () => {
    const midnight = wallClockToUtc(new Date(2026, 7, 18), 0, 0, TIMEZONE);
    expect(
      kitBackgroundToCreateSlot({ date: midnight.toISOString() }, TIMEZONE),
    ).toEqual({ date: "2026-08-18", hour: "0" });
  });
});

describe("parseKitVisibleDate", () => {
  it("parses YYYY-MM-DD as a picker calendar day", () => {
    const date = parseKitVisibleDate("2026-08-18", TIMEZONE);
    expect(toKitInitialDate(date)).toBe("2026-08-18");
  });

  it("converts a kit ISO callback into the user-timezone calendar day", () => {
    const start = wallClockToUtc(new Date(2026, 7, 18), 9, 0, TIMEZONE);
    const date = parseKitVisibleDate(start.toISOString(), TIMEZONE);
    expect(toKitInitialDate(date)).toBe("2026-08-18");
  });
});

describe("toKitDayShadeRegions", () => {
  const colors = { workday: "workday-color", weekend: "weekend-color" };

  it("maps working days and Sat/Sun off days to full-day kit weekday regions", () => {
    const regions = toKitDayShadeRegions([1, 2, 3, 4, 5], colors);

    expect(Object.keys(regions).sort()).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
    expect(regions["1"]).toEqual([
      {
        start: 0,
        end: 1440,
        backgroundColor: "workday-color",
        enableBackgroundInteraction: true,
      },
    ]);
    expect(regions["6"]?.[0]?.backgroundColor).toBe("weekend-color");
    expect(regions["7"]?.[0]?.backgroundColor).toBe("weekend-color");
  });

  it("leaves non-working weekdays unshaded and shades a working Sunday as workday", () => {
    const regions = toKitDayShadeRegions([0, 1, 2, 4], colors);

    expect(regions["3"]).toBeUndefined();
    expect(regions["5"]).toBeUndefined();
    expect(regions["7"]?.[0]?.backgroundColor).toBe("workday-color");
    expect(regions["6"]?.[0]?.backgroundColor).toBe("weekend-color");
  });
});

describe("kitCreatedRangeToInstants", () => {
  it("keeps the swept wall-clock range across the Amsterdam DST switch", () => {
    // 01:30 CET to 03:30 CEST on 2026-03-29 is one hour of real time.
    expect(
      kitCreatedRangeToInstants({
        start: { dateTime: "2026-03-29T01:30:00.000+01:00", timeZone: TIMEZONE },
        end: { dateTime: "2026-03-29T03:30:00.000+02:00", timeZone: TIMEZONE },
      }),
    ).toEqual({
      start: "2026-03-29T00:30:00.000Z",
      end: "2026-03-29T01:30:00.000Z",
    });
  });

  it("ignores date-only, invalid and empty ranges", () => {
    expect(
      kitCreatedRangeToInstants({
        start: { date: "2026-03-29" },
        end: { date: "2026-03-30" },
      }),
    ).toBeNull();
    expect(
      kitCreatedRangeToInstants({
        start: { dateTime: "not a date" },
        end: { dateTime: "2026-03-29T03:30:00.000+02:00" },
      }),
    ).toBeNull();
    expect(
      kitCreatedRangeToInstants({
        start: { dateTime: "2026-03-29T03:30:00.000+02:00" },
        end: { dateTime: "2026-03-29T03:30:00.000+02:00" },
      }),
    ).toBeNull();
  });
});
