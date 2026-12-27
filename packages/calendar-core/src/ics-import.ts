import ICAL from "ical.js";
import { RecurrenceEngine } from "@workspace/calendar-ics/recurrence";
import {
  type IcsEventZone,
  resolveIcsEventZone,
} from "@workspace/calendar-ics/windows-zones";
import {
  eventParticipantInputSchema,
  type EventParticipantInput,
  MAX_EVENT_PARTICIPANTS,
  recurrenceRuleObjectSchema,
  timezoneSchema,
} from "./route-schemas";
import { resolveTimezone, zonedDateTimeToUtc } from "./timezone";
import type { CreateEventRequest } from "./types";

type IcsTime = InstanceType<typeof ICAL.Time>;
type IcsComponent = InstanceType<typeof ICAL.Component>;
export type ParsedImportEvent = Omit<CreateEventRequest, "calendarId"> & {
  sourceUid: string;
  occurrenceDate?: string;
  excludedDates: string[];
};

function text(component: IcsComponent, name: string): string {
  const value = component.getFirstPropertyValue(name);
  return typeof value === "string" ? value : "";
}

function eventZone(component: IcsComponent, fallback: string): IcsEventZone {
  const start = component.getFirstPropertyValue("dtstart");
  if (
    start instanceof ICAL.Time &&
    !start.isDate &&
    start.zone === ICAL.Timezone.utcTimezone
  ) {
    // A UTC series stays in UTC so its occurrences never shift across DST; a single event shows in the calendar's zone.
    const single =
      !component.hasProperty(DEFERRED_RRULE) &&
      !component.hasProperty("recurrence-id");
    return { timezone: single ? timezoneSchema.parse(fallback) : "UTC", readIn: "UTC" };
  }
  const tzid = component.getFirstProperty("dtstart")?.getParameter("tzid");
  const zone = resolveIcsEventZone(
    typeof tzid === "string" ? tzid : fallback,
    fallback,
  );
  return { timezone: timezoneSchema.parse(zone.timezone), readIn: zone.readIn };
}

function instant(time: IcsTime, timezone: string): Date {
  if (!time.isDate && time.zone !== ICAL.Timezone.localTimezone)
    return time.toJSDate();
  return zonedDateTimeToUtc(
    {
      year: time.year,
      month: time.month,
      day: time.day,
      hours: time.isDate ? 0 : time.hour,
      minutes: time.isDate ? 0 : time.minute,
      seconds: time.isDate ? 0 : time.second,
    },
    timezone,
  );
}

/** ical.js validates RRULE while parsing the whole file, so rules are renamed and read per event instead. */
const DEFERRED_RRULE = "x-solace-rrule";
const REPEATED_BY = ["BYDAY", "BYMONTHDAY", "BYMONTH"];
/** A rule that names one time names the one its event starts at. */
const START_TIME = ["BYHOUR", "BYMINUTE", "BYSECOND"];

function recurrence(
  component: IcsComponent,
  timezone: string,
  readIn: string,
  allDay: boolean,
): string | undefined {
  const value = component.getFirstPropertyValue(DEFERRED_RRULE);
  if (typeof value !== "string") return undefined;
  const rule = ICAL.Recur.fromString(value);
  if (
    Object.entries(rule.parts).some(
      ([key, values]) =>
        !REPEATED_BY.includes(key) &&
        !(START_TIME.includes(key) && values?.length === 1),
    )
  ) {
    throw new Error("Unsupported recurrence");
  }
  const weekdays = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
  const byWeekDay = rule.parts.BYDAY?.map((day) => weekdays.indexOf(day));
  // ical.js counts Sunday as 1. The week start matters only to a rule that skips weeks and names a day between it and Monday.
  const weekStart = rule.wkst - 1;
  const intoWeek = (day: number) => (day - weekStart + 7) % 7;
  const movesDay =
    rule.freq === "WEEKLY" &&
    rule.interval > 1 &&
    byWeekDay?.some((day) => intoWeek(day) < intoWeek(1));
  if (rule.until?.isDate && !allDay) {
    // A bare date lasts through the end of that day.
    rule.until.isDate = false;
    rule.until.hour = 23;
    rule.until.minute = 59;
    rule.until.second = 59;
  }
  const parsed = recurrenceRuleObjectSchema.parse({
    frequency: rule.freq.toLowerCase(),
    interval: rule.interval,
    count: rule.until ? undefined : (rule.count ?? undefined),
    until: rule.until ? instant(rule.until, readIn).toISOString() : undefined,
    timezone,
    byWeekDay,
    // A day past the end of a month falls on its last one, so 31 is what -1 names.
    byMonthDay: rule.parts.BYMONTHDAY?.map((day) => (day === -1 ? 31 : day)),
    byMonth: rule.parts.BYMONTH,
    ...(movesDay ? { weekStart } : {}),
  });
  const json = JSON.stringify(parsed);
  // The API refuses the whole import over a rule it would not store, so only this event is skipped.
  const stored = RecurrenceEngine.parseRecurrenceRule(json);
  if (!stored || RecurrenceEngine.validateRecurrenceRule(stored).length > 0)
    throw new Error("Unsupported recurrence");
  return json;
}

const MAX_NAME_LENGTH = 120;

/** The organizer comes first, so an all-hands meeting keeps it under the cap and one also listed as an attendee stays the organizer; someone without a mail address is left out. */
function attendees(component: IcsComponent): EventParticipantInput[] {
  const all = ["organizer", "attendee"].flatMap((role) =>
    component.getAllProperties(role).flatMap((property) => {
      const value = property.getFirstValue();
      const name = property.getParameter("cn");
      const state = property.getParameter("partstat");
      const status =
        typeof state === "string" ? state.toLowerCase() : "pending";
      const person = eventParticipantInputSchema.safeParse({
        email:
          typeof value === "string"
            ? value
                .replace(/^mailto:/i, "")
                .trim()
                .toLowerCase()
            : "",
        displayName:
          typeof name === "string" ? name.slice(0, MAX_NAME_LENGTH) : undefined,
        role,
        status:
          role === "organizer"
            ? "accepted"
            : ["accepted", "declined", "tentative"].includes(status)
              ? status
              : "pending",
      });
      // Zod checked it; apps/web's non-strict build infers its keys as optional.
      return person.success ? [person.data as EventParticipantInput] : [];
    }),
  );
  const emails = new Set<string>();
  return all
    .filter(({ email }) => !emails.has(email) && emails.add(email))
    .slice(0, MAX_EVENT_PARTICIPANTS);
}

function parseEvent(
  component: IcsComponent,
  fallback: string,
): ParsedImportEvent {
  // Without a list, ical.js searches the whole file for this event's overrides, which are read on their own here.
  const event = new ICAL.Event(component, { exceptions: [] });
  if (
    !event.uid ||
    !component.hasProperty("dtstart") ||
    component.hasProperty("rdate")
  )
    throw new Error("Unsupported event");
  const { timezone, readIn } = eventZone(component, fallback);
  const allDay = event.startDate.isDate;
  const start = instant(event.startDate, readIn);
  let end = instant(event.endDate, readIn);
  // An event that ends as it starts, also for want of an end, lasts an hour or its one day.
  if (end.getTime() === start.getTime()) {
    end = allDay
      ? instant(event.startDate.clone().adjust(1, 0, 0, 0), readIn)
      : new Date(start.getTime() + 60 * 60 * 1000);
  }
  if (allDay) end.setTime(end.getTime() - 1);
  if (
    !Number.isFinite(start.getTime()) ||
    !Number.isFinite(end.getTime()) ||
    end <= start
  )
    throw new Error("Invalid event dates");
  const override = component.getFirstPropertyValue("recurrence-id");
  return {
    sourceUid: event.uid,
    occurrenceDate:
      override instanceof ICAL.Time
        ? instant(override, readIn).toISOString()
        : undefined,
    title: event.summary || "Untitled event",
    description: event.description || undefined,
    location: event.location || undefined,
    start: start.toISOString(),
    end: end.toISOString(),
    allDay,
    timezone,
    recurrence: recurrence(component, timezone, readIn, allDay),
    attendees: attendees(component),
    excludedDates: [
      ...new Set(
        component
          .getAllProperties("exdate")
          .flatMap((property) =>
            property
              .getValues()
              .flatMap((value: unknown) =>
                value instanceof ICAL.Time
                  ? [instant(value, readIn).toISOString()]
                  : [],
              ),
          ),
      ),
    ],
  };
}

/** Defers only event RRULEs; VTIMEZONE STANDARD/DAYLIGHT rules must stay readable for offsets. */
function deferEventRules(content: string): string {
  let inEvent = false;
  return content.replace(
    /^(?:BEGIN|END):VEVENT\b|^RRULE(?=[;:])/gim,
    (match) => {
      if (match.toUpperCase().startsWith("BEGIN")) inEvent = true;
      else if (match.toUpperCase().startsWith("END")) inEvent = false;
      else if (inEvent) return DEFERRED_RRULE.toUpperCase();
      return match;
    },
  );
}

/** The unfolded lines that hold a property: ical.js refuses the whole file over any other. */
function propertyLines(content: string): string {
  return content
    .replace(/^\uFEFF/, "")
    .replace(/\r?\n[ \t]/g, "")
    .split(/\r?\n/)
    .filter((line) => line.includes(":"))
    .join("\r\n");
}

/** Every calendar of a file, each with the time zones it defines. */
function readCalendars(content: string): IcsComponent[] {
  const parsed: unknown[] = ICAL.parse(deferEventRules(propertyLines(content)));
  // ical.js returns a single calendar as itself and more of them as a list.
  const roots = Array.isArray(parsed[0]) ? parsed : [parsed];
  return roots.map((root) => {
    const calendar = new ICAL.Component(root as unknown[]);
    if (calendar.name !== "vcalendar") throw new Error("Invalid calendar");
    return calendar;
  });
}

/** Parses untrusted ICS only on-device; errors never echo file contents. */
export function parseIcsImport(content: string, timezone?: string | null) {
  let calendars: IcsComponent[];
  try {
    calendars = readCalendars(content);
  } catch {
    throw new Error("Invalid calendar file");
  }
  const components = calendars.flatMap((calendar) => {
    const fallback = resolveIcsEventZone(
      text(calendar, "x-wr-timezone") || undefined,
      resolveTimezone(timezone),
    ).timezone;
    return calendar
      .getAllSubcomponents("vevent")
      .map((component) => ({ component, fallback }));
  });
  if (components.length > 10_000)
    throw new Error("Calendar file contains too many events");
  const events: ParsedImportEvent[] = [];
  const errors: string[] = [];
  const cancelledDates = new Map<string, string[]>();
  let cancelled = 0;
  for (const [index, { component, fallback }] of components.entries()) {
    const isCancelled = text(component, "status").toUpperCase() === "CANCELLED";
    if (isCancelled) cancelled++;
    try {
      const event = parseEvent(component, fallback);
      if (!isCancelled) events.push(event);
      else if (event.occurrenceDate)
        cancelledDates.set(event.sourceUid, [
          ...(cancelledDates.get(event.sourceUid) ?? []),
          event.occurrenceDate,
        ]);
    } catch {
      if (!isCancelled)
        errors.push(
          `Event ${index + 1} has invalid dates, participants, or an unsupported recurrence rule.`,
        );
    }
  }
  return {
    // A cancelled date leaves its series.
    events: events.map((event) => {
      const dates = event.recurrence && cancelledDates.get(event.sourceUid);
      return dates
        ? { ...event, excludedDates: [...new Set([...event.excludedDates, ...dates])] }
        : event;
    }),
    errors,
    eventsTotal: components.length - cancelled,
    calendarName:
      calendars.map((calendar) => text(calendar, "x-wr-calname")).find(Boolean) ||
      undefined,
  };
}
