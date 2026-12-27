import { describe, expect, it } from "@jest/globals";
import { parseIcsImport } from "../ics-import";
import {
  describeMailInviteTime,
  extractMailCalendarInvite,
  parseMailCalendarInviteFromIcs,
  parseMailCalendarInvitesFromIcs,
} from "../mail-calendar-invite";

const NOW = new Date("2026-12-03T10:00:00.000Z");
const ZONE = "Europe/Amsterdam";

function invite(...lines: string[]) {
  const parsed = parseMailCalendarInviteFromIcs(
    ["BEGIN:VCALENDAR", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:a@example.com", ...lines, "END:VEVENT", "END:VCALENDAR"].join("\r\n"),
  );
  if (!parsed) throw new Error("not an invitation");
  return parsed;
}

describe("describeMailInviteTime", () => {
  it("gives one line for an event within a day, in the user's zone", () => {
    expect(
      describeMailInviteTime(invite("DTSTART:20261210T140000Z", "DTEND:20261210T151500Z"), ZONE, "24h", NOW),
    ).toEqual({
      weekday: "Thu",
      day: "10",
      when: "Thursday 10 December, 15:00 – 16:15",
      lines: ["Thursday 10 December", "15:00 – 16:15"],
    });
  });

  it("uses the day it is for the user, not in UTC", () => {
    expect(
      describeMailInviteTime(invite("DTSTART:20261210T233000Z", "DTEND:20261211T000000Z"), ZONE, "24h", NOW),
    ).toMatchObject({ weekday: "Fri", day: "11", when: "Friday 11 December, 00:30 – 01:00" });
  });

  it("names both days of an event that runs past midnight", () => {
    const time = describeMailInviteTime(invite("DTSTART:20261210T210000Z", "DTEND:20261211T010000Z"), ZONE, "24h", NOW);
    expect(time?.day).toBe("10");
    expect(time?.when).toMatch(/10.*22:00 – .*11.*02:00/);
    expect(time?.lines.join(" ")).toBe(time?.when);
  });

  it("leaves the exclusive end day out of an all-day event", () => {
    expect(
      describeMailInviteTime(invite("DTSTART;VALUE=DATE:20261210", "DTEND;VALUE=DATE:20261211"), ZONE, "24h", NOW),
    ).toEqual({ weekday: "Thu", day: "10", when: "Thursday 10 December", lines: ["Thursday 10 December"] });
    expect(
      describeMailInviteTime(invite("DTSTART;VALUE=DATE:20261210", "DTEND;VALUE=DATE:20261213"), ZONE, "24h", NOW)?.when,
    ).toBe("Thu 10 Dec – Sat 12 Dec");
  });

  it("gives the start alone without an end, and nothing without a start", () => {
    expect(describeMailInviteTime(invite("DTSTART:20261210T140000Z"), ZONE, "24h", NOW)?.when).toBe(
      "Thursday 10 December, 15:00",
    );
    expect(describeMailInviteTime(invite(), ZONE, "24h", NOW)).toBeNull();
  });

  it.each([
    ["an IANA zone", "DTSTART;TZID=America/New_York:20261210T090000", "DTEND;TZID=America/New_York:20261210T093000"],
    ["a Windows zone", 'DTSTART;TZID="Eastern Standard Time":20261210T090000', 'DTEND;TZID="Eastern Standard Time":20261210T093000'],
    ["a quoted zone with colons", 'DTSTART;TZID="(UTC-05:00) Eastern Time (US & Canada)":20261210T090000', 'DTEND;TZID="(UTC-05:00) Eastern Time (US & Canada)":20261210T093000'],
  ])("reads %s as the wall time there", (_name, start, end) => {
    expect(describeMailInviteTime(invite(start, end), ZONE, "24h", NOW)?.when).toBe("Thursday 10 December, 15:00 – 15:30");
  });

  it("follows the zone the event names through its daylight saving", () => {
    const summer = invite("DTSTART;TZID=America/New_York:20260710T090000", "DTEND;TZID=America/New_York:20260710T093000");
    expect(describeMailInviteTime(summer, "Asia/Tokyo", "24h", NOW)?.when).toMatch(/22:00 – 22:30$/);
  });

  it("reads a time without a zone, or in a zone nobody knows, as the reader's own", () => {
    for (const start of ["DTSTART:20261210T090000", "DTSTART;TZID=Office time:20261210T090000"]) {
      expect(describeMailInviteTime(invite(start), "Asia/Tokyo", "24h", NOW)?.when).toBe("Thursday 10 December, 09:00");
    }
  });

  it("keeps an all-day date the same day whatever zone it names", () => {
    const allDay = invite("DTSTART;TZID=Pacific/Auckland;VALUE=DATE:20261210", "DTEND;TZID=Pacific/Auckland;VALUE=DATE:20261211");
    expect(describeMailInviteTime(allDay, "America/Los_Angeles", "24h", NOW)).toMatchObject({ day: "10", when: "Thursday 10 December" });
  });

  it("says nothing about a time it cannot read", () => {
    expect(describeMailInviteTime(invite("DTSTART:20261399T996600"), ZONE, "24h", NOW)).toBeNull();
    expect(describeMailInviteTime(invite("DTSTART:tomorrow"), ZONE, "24h", NOW)).toBeNull();
  });

  it("reads a floating time in the calendar's own zone when the file names one", () => {
    const file = "BEGIN:VCALENDAR\r\nX-WR-TIMEZONE:America/New_York\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART:20261210T090000\r\nEND:VEVENT\r\nEND:VCALENDAR";
    const parsed = parseMailCalendarInviteFromIcs(file);
    expect(parsed && describeMailInviteTime(parsed, ZONE, "24h", NOW)?.when).toBe("Thursday 10 December, 15:00");
  });
});

const OFFICE_ZONES = {
  "last Sundays": ["+0100", "+0200", "FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3", "FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10"],
  "second and first Sundays": ["-0500", "-0400", "FREQ=YEARLY;BYMONTH=3;BYDAY=2SU", "FREQ=YEARLY;BYMONTH=11;BYDAY=1SU"],
  "a southern summer": ["+1030", "+1130", "FREQ=YEARLY;BYMONTH=10;BYDAY=1SU", "FREQ=YEARLY;BYMONTH=4;BYDAY=1SU"],
  "a half-hour zone without summer time": ["+0545", "", "", ""],
} as const;

describe("a zone the file defines itself", () => {
  it.each(Object.entries(OFFICE_ZONES))("reads %s as the calendar import does", (_name, [standard, daylight, toDaylight, toStandard]) => {
    const part = (kind: string, start: string, from: string, to: string, rule: string) =>
      [`BEGIN:${kind}`, `DTSTART:${start}`, `TZOFFSETFROM:${from}`, `TZOFFSETTO:${to}`, ...(rule ? [`RRULE:${rule}`] : []), `END:${kind}`];
    const zone = [
      "BEGIN:VTIMEZONE", "TZID:Office time",
      ...part("STANDARD", "19701101T030000", daylight || standard, standard, toStandard),
      ...(daylight ? part("DAYLIGHT", "19700301T020000", standard, daylight, toDaylight) : []),
      "END:VTIMEZONE",
    ];
    for (let month = 1; month <= 12; month += 1) {
      for (const day of ["02", "15", "28"]) {
        const start = `2026${String(month).padStart(2, "0")}${day}T093000`;
        const file = [
          "BEGIN:VCALENDAR", "VERSION:2.0", "METHOD:REQUEST",
          "BEGIN:VEVENT", "UID:a@example.com", `DTSTART;TZID=Office time:${start}`, "SUMMARY:Review", "END:VEVENT",
          ...zone, "END:VCALENDAR",
        ].join("\r\n");
        const imported = parseIcsImport(file, "Asia/Tokyo").events[0]?.start;
        const parsed = parseMailCalendarInviteFromIcs(file);
        const expected = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit" }).format(new Date(imported ?? ""));
        expect([start, parsed && describeMailInviteTime(parsed, "UTC", "24h", NOW)?.when.slice(-5)]).toEqual([start, expected]);
      }
    }
  });
});

describe("extractMailCalendarInvite", () => {
  const ics = ["BEGIN:VCALENDAR", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:walk@example.com", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  const others = [
    { name: "server.log", type: "text/x-log", content: `PRIVATE LOG\r\n${ics}` },
    { name: "Attachment", type: "application/octet-stream", content: new TextEncoder().encode(`PRIVATE\r\n${ics}`) },
    { name: "message.eml", type: "message/rfc822", content: `Subject: PRIVATE\r\n\r\n${ics}` },
  ];

  it("reads no file that merely contains a calendar, since the invitation is sent to the server whole", () => {
    for (const file of others) expect(extractMailCalendarInvite({ attachments: [file] })).toBeNull();
    expect(extractMailCalendarInvite({ attachments: [...others, { type: "text/calendar; method=REQUEST", content: ics }] })?.icsContent).toBe(ics);
    expect(extractMailCalendarInvite({ attachments: [...others, { name: "invite.ics", type: "application/octet-stream", content: ics }] })?.icsContent).toBe(ics);
  });

  it("takes text pasted in a mail for no invitation", () => {
    const message = { id: "m", bodyValues: { text: { value: `Look at this:\n${ics}` } } };
    expect(extractMailCalendarInvite({ message, attachments: [{ name: "notes.txt", type: "text/plain", content: ics }] })).toBeNull();
  });
});

describe("an invitation to one date of a series", () => {
  it.each([
    ["a UTC time", "RECURRENCE-ID:20261210T140000Z", "2026-12-10T14:00:00.000Z"],
    ["a wall time in a zone", "RECURRENCE-ID;TZID=America/New_York:20261210T090000", "2026-12-10T14:00:00.000Z"],
    ["a day", "RECURRENCE-ID;VALUE=DATE:20261210", "2026-12-10T00:00:00.000Z"],
  ])("is filed under the date it names as %s", (_name, date, instant) => {
    expect(invite(date, "DTSTART:20261211T090000Z").uid).toBe(`a@example.com::RECURRENCE::${instant}`);
  });

  it("is about the series when the file holds that too, whatever comes first", () => {
    const event = (...lines: string[]) => ["BEGIN:VEVENT", "UID:a@example.com", ...lines, "END:VEVENT"];
    const file = ["BEGIN:VCALENDAR", ...event("RECURRENCE-ID:20261210T140000Z", "SUMMARY:Moved"), ...event("RRULE:FREQ=WEEKLY", "SUMMARY:Weekly"), "END:VCALENDAR"].join("\r\n");
    expect(parseMailCalendarInviteFromIcs(file)).toMatchObject({ uid: "a@example.com", title: "Weekly" });
    expect(parseMailCalendarInvitesFromIcs(file).map(({ title }) => title)).toEqual(["Moved", "Weekly"]);
  });
});
