import ICAL from "ical.js";
import { buildIcsCalendar, type IcsBuildEventInput } from "@workspace/calendar-ics";
import { RecurrenceEngine } from "@workspace/calendar-ics/recurrence";
import { parseIcsImport } from "../ics-import";
import { MAX_EVENT_PARTICIPANTS } from "../route-schemas";

const wrap = (event: string) =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:Private\r\n${event}\r\nEND:VCALENDAR`;

describe("on-device ICS import", () => {
  it("round-trips a weekly 09:00 Amsterdam series that stays at 09:00 in July", () => {
    const weekly: IcsBuildEventInput = {
      uid: "series@solace-calendar.local",
      title: "Standup",
      start: new Date("2026-01-05T08:00:00.000Z"),
      end: new Date("2026-01-05T08:30:00.000Z"),
      timezone: "Europe/Amsterdam",
      recurrence: { frequency: "weekly", interval: 1 },
    };
    const [series] = parseIcsImport(buildIcsCalendar({ calendar: { name: "Work" }, events: [weekly] })).events;
    expect(series?.timezone).toBe("Europe/Amsterdam");
    expect(series?.start).toBe(weekly.start.toISOString());
    if (!series?.recurrence) throw new Error("The series lost its rule");

    const [july] = RecurrenceEngine.generateInstances(
      {
        id: series.sourceUid,
        start: new Date(series.start),
        end: new Date(series.end),
        recurrence: series.recurrence,
      },
      new Date("2026-07-01T00:00:00.000Z"),
      new Date("2026-07-08T00:00:00.000Z"),
    );
    const localTime = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Amsterdam",
      hour: "2-digit",
      minute: "2-digit",
    }).format(july?.date);
    expect(localTime).toBe("09:00");
  });

  it("parses multiple events, folded content, timezone and recurrence", () => {
    const result = parseIcsImport(
      wrap(`BEGIN:VEVENT
UID:private@example.com
DTSTART;TZID=Europe/Amsterdam:20260329T100000
DTEND;TZID=Europe/Amsterdam:20260329T110000
SUMMARY:Private
 appointment
DESCRIPTION:Line one\\nLine two
RRULE:FREQ=WEEKLY;COUNT=3;BYDAY=SU
EXDATE;TZID=Europe/Amsterdam:20260405T100000
END:VEVENT
BEGIN:VEVENT
UID:holiday
DTSTART;VALUE=DATE:20260329
DTEND;VALUE=DATE:20260331
SUMMARY:Holiday
END:VEVENT`),
      "Europe/Amsterdam",
    );
    expect(result.errors).toEqual([]);
    expect(result.events[0]).toMatchObject({
      title: "Privateappointment",
      description: "Line one\nLine two",
      start: "2026-03-29T08:00:00.000Z",
      end: "2026-03-29T09:00:00.000Z",
      excludedDates: ["2026-04-05T08:00:00.000Z"],
    });
    expect(JSON.parse(result.events[0]?.recurrence ?? "{}")).toMatchObject({
      frequency: "weekly",
      count: 3,
      byWeekDay: [0],
    });
    expect(result.events[1]).toMatchObject({
      allDay: true,
      start: "2026-03-28T23:00:00.000Z",
      end: "2026-03-30T21:59:59.999Z",
    });
  });

  it("keeps recurrence overrides associated with their source series", () => {
    const result = parseIcsImport(
      wrap(`BEGIN:VEVENT
UID:series
RECURRENCE-ID:20260601T090000Z
DTSTART:20260601T110000Z
DTEND:20260601T120000Z
SUMMARY:Moved
END:VEVENT`),
      "UTC",
    );
    expect(result.events[0]).toMatchObject({
      sourceUid: "series",
      occurrenceDate: "2026-06-01T09:00:00.000Z",
    });
  });

  it("skips only the event whose recurrence rule cannot be read", () => {
    const result = parseIcsImport(
      wrap(`BEGIN:VEVENT
UID:fortnightly
DTSTART:20260601T090000Z
SUMMARY:Unreadable rule
RRULE:FREQ=FORTNIGHTLY
END:VEVENT
BEGIN:VEVENT
UID:weekly
DTSTART:20260602T090000Z
SUMMARY:Readable rule
rrule;x-note=1:FREQ=WEEKLY;COUNT=2;BYDAY=TU
END:VEVENT`),
      "UTC",
    );
    expect(result.eventsTotal).toBe(2);
    expect(result.errors).toEqual([
      "Event 1 has invalid dates, participants, or an unsupported recurrence rule.",
    ]);
    expect(result.events.map((event) => event.sourceUid)).toEqual(["weekly"]);
    expect(JSON.parse(result.events[0]?.recurrence ?? "{}")).toMatchObject({
      frequency: "weekly",
      count: 2,
      byWeekDay: [2],
    });
  });

  it("skips events whose rule the API would refuse, so the rest still import", () => {
    const result = parseIcsImport(
      wrap(`BEGIN:VEVENT
UID:monthly-weekday
DTSTART:20260601T090000Z
SUMMARY:Weekday in a monthly rule
RRULE:FREQ=MONTHLY;BYDAY=MO
END:VEVENT
BEGIN:VEVENT
UID:count-and-until
DTSTART:20260601T090000Z
SUMMARY:Both ends
RRULE:FREQ=DAILY;COUNT=3;UNTIL=20260610T090000Z
END:VEVENT
BEGIN:VEVENT
UID:biweekly
DTSTART:20260601T090000Z
SUMMARY:Biweekly
RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO
END:VEVENT`),
      "UTC",
    );
    expect(result.errors).toEqual([
      "Event 1 has invalid dates, participants, or an unsupported recurrence rule.",
    ]);
    expect(result.events.map((event) => event.sourceUid)).toEqual(["count-and-until", "biweekly"]);
    // UNTIL wins over COUNT, as it does in a feed.
    expect(JSON.parse(result.events[0]?.recurrence ?? "{}")).toEqual({
      frequency: "daily",
      interval: 1,
      until: "2026-06-10T09:00:00.000Z",
      timezone: "UTC",
    });
  });

  const event = (uid: string, ...lines: string[]) =>
    ["BEGIN:VEVENT", `UID:${uid}`, "SUMMARY:Planned", ...lines, "END:VEVENT"].join("\r\n");
  const rule = (result: ReturnType<typeof parseIcsImport>) => JSON.parse(result.events[0]?.recurrence ?? "{}");

  it("reads a file with a byte-order mark, a line that holds no property and two calendars", () => {
    const calendar = (zone: string, uid: string) =>
      `BEGIN:VCALENDAR\r\nX-WR-TIMEZONE:${zone}\r\nno property\r\n${event(uid, "DTSTART:20260715T090000", "DESCRIPTION;X-LONG=a", " b:Folded before its value")}\r\nEND:VCALENDAR\r\n`;
    const result = parseIcsImport(`\uFEFF${calendar("Asia/Tokyo", "a")}${calendar("Europe/Amsterdam", "b")}`, "UTC");
    expect(result.errors).toEqual([]);
    expect(result.eventsTotal).toBe(2);
    expect(result.events.map(({ start, description }) => [start, description])).toEqual([
      ["2026-07-15T00:00:00.000Z", "Folded before its value"],
      ["2026-07-15T07:00:00.000Z", "Folded before its value"],
    ]);
  });

  it("leaves out only a guest without a mail address", () => {
    const result = parseIcsImport(
      wrap(event("guests", "DTSTART:20260601T090000Z", "ORGANIZER:invalid:nomail", "ATTENDEE:urn:uuid:1", `ATTENDEE;CN=${"a".repeat(130)}:mailto:guest@example.com`)),
      "UTC",
    );
    expect(result.errors).toEqual([]);
    expect(result.events[0]?.attendees?.map(({ email, displayName }) => [email, displayName?.length])).toEqual([["guest@example.com", 120]]);
  });

  it("gives an event that ends as it starts an hour, or its one day", () => {
    const result = parseIcsImport(
      wrap([
        event("timed", "DTSTART:20260601T090000Z", "DTEND:20260601T090000Z"),
        event("all-day", "DTSTART;VALUE=DATE:20260601", "DTEND;VALUE=DATE:20260601"),
      ].join("\r\n")),
      "UTC",
    );
    expect(result.errors).toEqual([]);
    expect(result.events.map(({ end }) => end)).toEqual(["2026-06-01T10:00:00.000Z", "2026-06-01T23:59:59.999Z"]);
  });

  it("repeats a timed event through the end of the day its rule ends on", () => {
    const result = parseIcsImport(
      wrap(event("until", "DTSTART;TZID=Europe/Amsterdam:20260601T090000", "RRULE:FREQ=DAILY;UNTIL=20260603")),
      "UTC",
    );
    expect(rule(result).until).toBe("2026-06-03T21:59:59.000Z");
  });

  it("keeps the day weeks start on only where it moves a date", () => {
    const weekStart = (text: string) => rule(parseIcsImport(wrap(event("weeks", "DTSTART:20260106T090000Z", `RRULE:${text}`)), "UTC")).weekStart;
    expect(weekStart("FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=SU,TU")).toBe(0);
    expect(weekStart("FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=MO,TU")).toBeUndefined();
    expect(weekStart("FREQ=WEEKLY;WKST=SU;BYDAY=SU,TU")).toBeUndefined();
  });

  it("leaves out cancelled events, and a cancelled date out of its series", () => {
    const result = parseIcsImport(
      wrap([
        event("series", "DTSTART:20260601T090000Z", "RRULE:FREQ=WEEKLY", "EXDATE:20260615T090000Z"),
        event("series", "RECURRENCE-ID:20260608T090000Z", "DTSTART:20260608T110000Z", "STATUS:CANCELLED"),
        event("gone", "DTSTART:20260601T090000Z", "STATUS:CANCELLED"),
      ].join("\r\n")),
      "UTC",
    );
    expect(result.eventsTotal).toBe(1);
    expect(result.events.map(({ sourceUid, excludedDates }) => [sourceUid, excludedDates])).toEqual([
      ["series", ["2026-06-15T09:00:00.000Z", "2026-06-08T09:00:00.000Z"]],
    ]);
  });

  it("reads back the guests and week start of our own export", () => {
    const people = [
      { email: "team@example.com", displayName: "Team: Support", role: "organizer" as const },
      { email: "guest@example.com", displayName: 'A; "B", C', role: "attendee" as const, status: "accepted" as const },
    ];
    const recurrence = { frequency: "weekly" as const, interval: 2, byWeekDay: [0, 2], weekStart: 0 };
    const exported = buildIcsCalendar({
      calendar: { name: "Work" },
      events: [{ uid: "guests", title: "Sync", start: new Date("2026-01-06T09:00:00.000Z"), end: new Date("2026-01-06T10:00:00.000Z"), participants: people, recurrence }],
    });
    const result = parseIcsImport(exported, "UTC");
    expect(result.events[0]?.attendees).toEqual([
      { ...people[0], status: "accepted" },
      { ...people[1], displayName: "A; 'B', C" },
    ]);
    expect(rule(result)).toMatchObject(recurrence);
  });

  it("reads floating times in the calendar's zone, else the user's, never a VTIMEZONE's", () => {
    const vtimezone = `BEGIN:VTIMEZONE
TZID:Asia/Tokyo
BEGIN:STANDARD
DTSTART:19700101T000000
TZOFFSETFROM:+0900
TZOFFSETTO:+0900
END:STANDARD
END:VTIMEZONE`;
    const floating = `BEGIN:VEVENT
UID:floating
DTSTART:20260715T090000
SUMMARY:Floating
END:VEVENT`;
    const read = (header: string) =>
      parseIcsImport(
        `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${header}${vtimezone}\r\n${floating}\r\nEND:VCALENDAR`,
        "Europe/Amsterdam",
      ).events[0];
    expect(read("X-WR-TIMEZONE:America/New_York\r\n")).toMatchObject({
      start: "2026-07-15T13:00:00.000Z",
      timezone: "America/New_York",
    });
    expect(read("")).toMatchObject({
      start: "2026-07-15T07:00:00.000Z",
      timezone: "Europe/Amsterdam",
    });
  });

  it("files Windows names and labels under IANA zones and unknown ones under the user's", () => {
    const at = (tzid: string) =>
      `BEGIN:VEVENT\r\nUID:${tzid}\r\nDTSTART;TZID=${tzid}:20260715T090000\r\nSUMMARY:Zone\r\nEND:VEVENT`;
    const tzids = [
      "Romance Standard Time",
      '"(UTC+01:00) Brussels, Copenhagen, Madrid, Paris"',
      '"(UTC+03:00) Nowhere"',
      '"(UTC+05:45) Somewhere new"',
      "Mars/Olympus_Mons",
    ];
    const result = parseIcsImport(
      wrap(tzids.map(at).join("\r\n")),
      "America/Los_Angeles",
    );
    expect(result.errors).toEqual([]);
    expect(
      result.events.map((event) => [event.timezone, event.start]),
    ).toEqual([
      ["Europe/Paris", "2026-07-15T07:00:00.000Z"],
      ["Europe/Paris", "2026-07-15T07:00:00.000Z"],
      ["Etc/GMT-3", "2026-07-15T06:00:00.000Z"],
      ["America/Los_Angeles", "2026-07-15T03:15:00.000Z"],
      ["America/Los_Angeles", "2026-07-15T16:00:00.000Z"],
    ]);
  });

  it("reads half-hour and quarter-hour offsets where Intl knows only named zones, as on a phone", () => {
    const { DateTimeFormat } = Intl;
    const namedZonesOnly = jest.spyOn(Intl, "DateTimeFormat").mockImplementation(((locale, options) => {
      if (/^[+-]\d/.test(options?.timeZone ?? "")) throw new RangeError("Invalid timezone name!");
      return new DateTimeFormat(locale, options);
    }) as typeof Intl.DateTimeFormat);
    try {
      const result = parseIcsImport(
        wrap(["+0845", "-0930"].map((tzid) => `BEGIN:VEVENT\r\nUID:${tzid}\r\nDTSTART;TZID=${tzid}:20260715T090000\r\nSUMMARY:Zone\r\nEND:VEVENT`).join("\r\n")),
        "Europe/Amsterdam",
      );
      expect(result.errors).toEqual([]);
      expect(result.events.map(({ start }) => start)).toEqual(["2026-07-15T00:15:00.000Z", "2026-07-15T18:30:00.000Z"]);
    } finally {
      namedZonesOnly.mockRestore();
    }
  });

  it("reads a custom TZID by its own VTIMEZONE, even one defined after the event", () => {
    const result = parseIcsImport(
      wrap(`BEGIN:VEVENT
UID:custom
DTSTART;TZID=Office time:20261102T090000
SUMMARY:After the change
END:VEVENT
BEGIN:VEVENT
UID:summer
DTSTART;TZID=Office time:20260715T090000
SUMMARY:Daylight saving time
END:VEVENT
BEGIN:VTIMEZONE
TZID:Office time
BEGIN:STANDARD
DTSTART:19701025T030000
TZOFFSETFROM:+0200
TZOFFSETTO:+0100
RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU
END:STANDARD
BEGIN:DAYLIGHT
DTSTART:19700329T020000
TZOFFSETFROM:+0100
TZOFFSETTO:+0200
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU
END:DAYLIGHT
END:VTIMEZONE`),
      "UTC",
    );
    expect(result.events[0]).toMatchObject({
      start: "2026-11-02T08:00:00.000Z",
    });
    expect(result.events[1]).toMatchObject({
      start: "2026-07-15T07:00:00.000Z",
    });
  });

  it("rejects malformed input without echoing its contents", () => {
    expect(() => parseIcsImport("private garbage", "UTC")).toThrow(
      "Invalid calendar file",
    );
  });

  it("keeps UTC recurrence in UTC and supplies the existing one-hour default duration", () => {
    const result = parseIcsImport(
      wrap(`BEGIN:VEVENT
UID:utc
DTSTART:20260328T090000Z
SUMMARY:UTC meeting
RRULE:FREQ=DAILY
END:VEVENT`),
      "Europe/Amsterdam",
    );
    expect(result.events[0]).toMatchObject({
      timezone: "UTC",
      end: "2026-03-28T10:00:00.000Z",
    });
    expect(JSON.parse(result.events[0]?.recurrence ?? "{}")).toMatchObject({
      timezone: "UTC",
    });
  });

  it("keeps the organizer and at most 200 people", () => {
    const attendees = Array.from(
      { length: 250 },
      (_, index) => `ATTENDEE;PARTSTAT=ACCEPTED:mailto:guest-${index}@example.com`,
    ).join("\r\n");
    const result = parseIcsImport(
      wrap(`BEGIN:VEVENT
UID:all-hands
DTSTART:20260601T090000Z
DTEND:20260601T100000Z
SUMMARY:All hands
${attendees}
ORGANIZER:mailto:host@example.com
END:VEVENT`),
      "UTC",
    );
    expect(result.events[0]).not.toHaveProperty("participants");
    const people = result.events[0]?.attendees ?? [];
    expect(people).toHaveLength(MAX_EVENT_PARTICIPANTS);
    expect(people[0]).toMatchObject({
      email: "host@example.com",
      role: "organizer",
    });
    expect(people[1]?.email).toBe("guest-0@example.com");
  });

  it("lists an organizer who also attends once, as the organizer", () => {
    const result = parseIcsImport(
      wrap(`BEGIN:VEVENT
UID:both
DTSTART:20260601T090000Z
DTEND:20260601T100000Z
SUMMARY:Review
ATTENDEE:mailto:Host@example.com
ATTENDEE:mailto:guest@example.com
ORGANIZER:mailto:host@example.com
END:VEVENT`),
      "UTC",
    );
    expect(result.events[0]?.attendees?.map(({ email, role }) => [email, role])).toEqual([
      ["host@example.com", "organizer"],
      ["guest@example.com", "attendee"],
    ]);
  });

  it("looks through the file's events once, not once per event", () => {
    const listed = jest.spyOn(ICAL.Component.prototype, "getAllSubcomponents");
    const event = (uid: string) =>
      `BEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:20260601T090000Z\r\nDTEND:20260601T100000Z\r\nSUMMARY:Review\r\nEND:VEVENT`;
    try {
      expect(parseIcsImport(wrap(["a", "b", "c", "d"].map(event).join("\r\n")), "UTC").events).toHaveLength(4);
      expect(listed.mock.calls.filter(([name]) => name === "vevent")).toHaveLength(1);
    } finally {
      listed.mockRestore();
    }
  });

  it("shows a single UTC event in the calendar's zone without moving its instant", () => {
    const result = parseIcsImport(
      wrap(`BEGIN:VEVENT
UID:single
DTSTART:20260328T090000Z
DTEND:20260328T100000Z
SUMMARY:Single meeting
END:VEVENT`),
      "Europe/Amsterdam",
    );
    expect(result.events[0]).toMatchObject({
      timezone: "Europe/Amsterdam",
      start: "2026-03-28T09:00:00.000Z",
      end: "2026-03-28T10:00:00.000Z",
    });
  });
});
