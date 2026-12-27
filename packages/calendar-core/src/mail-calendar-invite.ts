import { isNamedIcsZone, resolveIcsEventZone } from "@workspace/calendar-ics/windows-zones";
import { addDays } from "date-fns";
import { fromZonedTime } from "date-fns-tz";
import { formatEventDayLine, formatPickerDate } from "./event-date";
import { icsFileZoneOffset } from "./ics-file-zone";
import { findIcsProperty, readIcsComponents, unfoldIcsLines } from "./ics-lines";
import type { JmapEmailMessage, MailAttachment } from "./mail-jmap-types";
import { formatClockTime, formatClockTimeRange, formatDateTimeLabel, type TimeFormat } from "./time-format";
import { getDeviceTimezone, isSamePickerDay, parseCalendarDayKey, utcToPickerDate } from "./timezone";

/** A date ("2026-12-10") or wall-clock time as the invitation writes it; a null zone is the reader's own. */
export type MailInviteTime = { wall: string; zone: string | null };

export type MailCalendarInvite = {
  /** The id its copy is filed under: the UID, and the date of an invitation to one date of a series. */
  uid: string;
  method: "REQUEST" | "CANCEL" | "REPLY" | string;
  title: string;
  description?: string;
  location?: string;
  start?: MailInviteTime;
  end?: MailInviteTime;
  icsContent: string;
};

/** Between the UID and the date in the id the server files one date of a series under. */
const ONE_DATE_MARK = "::RECURRENCE::";

export type MailCalendarAttachmentCandidate = {
  blobId: string;
  name?: string;
  type?: string;
};

export type MailCalendarMessageShape = {
  subject?: string | null;
  attachments?: Array<{
    blobId?: string | null;
    type?: string | null;
    name?: string | null;
  }> | null;
  bodyStructure?: {
    type?: string | null;
    blobId?: string | null;
    name?: string | null;
    subParts?: MailCalendarMessageShape["bodyStructure"][];
  } | null;
};

function unescapeIcsText(value: string): string {
  return value
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\")
    .trim();
}

function readProperty(lines: readonly string[], name: string): string | null {
  const property = findIcsProperty(lines, name);
  return property ? unescapeIcsText(property.value) : null;
}

/** An IANA zone is read as itself; any other name by the file's own VTIMEZONE first, as the server files it. */
function readZone(lines: readonly string[], parameters: string, wall: string): string | null {
  const tzid = parameters.match(/;TZID=("[^"]*"|[^;]*)/i)?.[1]?.replace(/^"(.*)"$/, "$1");
  if (!tzid) return readProperty(lines, "X-WR-TIMEZONE");
  return isNamedIcsZone(tzid) ? tzid : (icsFileZoneOffset(lines, tzid, wall) ?? tzid);
}

function readTime(lines: readonly string[], event: readonly string[], name: string): MailInviteTime | undefined {
  const property = findIcsProperty(event, name);
  const match = property?.value.match(/^(\d{4})-?(\d{2})-?(\d{2})(?:T(\d{2}):?(\d{2}):?(\d{2})?(Z)?)?$/i);
  if (!property || !match) return undefined;
  const [, year, month, day, hour, minute, second = "00", utc] = match;
  const date = `${year}-${month}-${day}`;
  if (!hour) return { wall: date, zone: null };
  return {
    wall: `${date}T${hour}:${minute}:${second}`,
    zone: utc ? "UTC" : readZone(lines, property.parameters, `${year}${month}${day}T${hour}${minute}${second}`),
  };
}

function inviteInstant(time: MailInviteTime, timezone: string): Date | null {
  const zone = time.zone ? resolveIcsEventZone(time.zone, timezone).readIn : timezone;
  const instant = fromZonedTime(time.wall, zone);
  return Number.isNaN(instant.getTime()) ? null : instant;
}

/** The date tile and when it is, on one line or split over `lines`; null for an invitation without a start. */
export function describeMailInviteTime(
  invite: Pick<MailCalendarInvite, "start" | "end">,
  timezone: string,
  timeFormat: TimeFormat,
  now: Date = new Date(),
): { weekday: string; day: string; when: string; lines: string[] } | null {
  if (!invite.start) return null;
  const today = utcToPickerDate(now, timezone);
  const describe = (day: Date, lines: string[], separator = ", ") => ({
    weekday: formatPickerDate(day, "EEE"),
    day: formatPickerDate(day, "d"),
    when: lines.join(separator),
    lines,
  });

  // A date is the same day in every zone; only a time is moved to the reader's.
  const firstDay = parseCalendarDayKey(invite.start.wall);
  if (firstDay) {
    const endDay = invite.end ? parseCalendarDayKey(invite.end.wall) : null;
    const lastDay = endDay && endDay > firstDay ? addDays(endDay, -1) : firstDay;
    return describe(firstDay, [formatEventDayLine(firstDay, lastDay, today)]);
  }

  const start = inviteInstant(invite.start, timezone);
  if (!start) return null;
  const end = invite.end ? inviteInstant(invite.end, timezone) : null;
  const startDay = utcToPickerDate(start, timezone);
  if (end && !isSamePickerDay(startDay, utcToPickerDate(end, timezone))) {
    const from = formatDateTimeLabel(start, timezone, timeFormat);
    return describe(startDay, [`${from} –`, formatDateTimeLabel(end, timezone, timeFormat)], " ");
  }
  const time = end ? formatClockTimeRange(start, end, timezone, timeFormat) : formatClockTime(start, timezone, timeFormat);
  return describe(startDay, [formatEventDayLine(startDay, startDay, today), time]);
}

export function looksLikeCalendarPayload(value: string): boolean {
  return /BEGIN:VCALENDAR/i.test(value);
}

function normalizeContentType(value?: string | null): string {
  return value?.split(";")[0]?.trim().toLowerCase() ?? "";
}

function hasIcsFilename(value?: string | null): boolean {
  const normalized = value?.trim().toLowerCase() ?? "";
  return normalized.endsWith(".ics") || normalized.endsWith(".ical");
}

export function isCalendarAttachmentMeta(
  type?: string | null,
  name?: string | null,
): boolean {
  return (
    normalizeContentType(type) === "text/calendar" || hasIcsFilename(name)
  );
}

function walkBodyStructureForCalendarBlobs(
  part: MailCalendarMessageShape["bodyStructure"],
  seen: Set<string>,
  candidates: MailCalendarAttachmentCandidate[],
): void {
  if (!part) {
    return;
  }

  const blobId = part.blobId?.trim();
  if (
    blobId &&
    !seen.has(blobId) &&
    isCalendarAttachmentMeta(part.type, part.name)
  ) {
    seen.add(blobId);
    candidates.push({
      blobId,
      name: part.name ?? undefined,
      type: part.type ?? undefined,
    });
  }

  for (const subPart of part.subParts ?? []) {
    walkBodyStructureForCalendarBlobs(subPart, seen, candidates);
  }
}

export function listCalendarAttachmentCandidates(
  message: MailCalendarMessageShape,
): MailCalendarAttachmentCandidate[] {
  const seen = new Set<string>();
  const candidates: MailCalendarAttachmentCandidate[] = [];

  for (const attachment of message.attachments ?? []) {
    const blobId = attachment.blobId?.trim();
    if (!blobId || seen.has(blobId)) {
      continue;
    }
    if (isCalendarAttachmentMeta(attachment.type, attachment.name)) {
      seen.add(blobId);
      candidates.push({
        blobId,
        name: attachment.name ?? undefined,
        type: attachment.type ?? undefined,
      });
    }
  }

  walkBodyStructureForCalendarBlobs(message.bodyStructure, seen, candidates);
  return candidates;
}

export function hasCalendarInvitationMetadata(
  message: MailCalendarMessageShape,
): boolean {
  if (listCalendarAttachmentCandidates(message).length > 0) {
    return true;
  }

  const subject = message.subject?.trim() ?? "";
  return (
    /\binvited you to\b/i.test(subject) ||
    /\b(?:invitation|invite):\b/i.test(subject)
  );
}

/** Every event an invitation holds: a series carries the dates moved in it beside itself. */
export function parseMailCalendarInvitesFromIcs(
  icsContent: string,
  fallbackTitle?: string | null,
): MailCalendarInvite[] {
  if (!looksLikeCalendarPayload(icsContent)) return [];
  const lines = unfoldIcsLines(icsContent);
  return readIcsComponents(lines, "VEVENT").flatMap((event) => readInvite(lines, event, icsContent, fallbackTitle) ?? []);
}

export function parseMailCalendarInviteFromIcs(
  icsContent: string,
  fallbackTitle?: string | null,
): MailCalendarInvite | null {
  const invites = parseMailCalendarInvitesFromIcs(icsContent, fallbackTitle);
  return invites.find((invite) => !invite.uid.includes(ONE_DATE_MARK)) ?? invites[0] ?? null;
}

function readInvite(
  lines: readonly string[],
  eventLines: readonly string[],
  icsContent: string,
  fallbackTitle?: string | null,
): MailCalendarInvite | null {
  const method = (readProperty(lines, "METHOD") ?? "REQUEST").toUpperCase();
  const uid = readProperty(eventLines, "UID");
  if (!uid) return null;
  const date = readTime(lines, eventLines, "RECURRENCE-ID");
  const named = date && inviteInstant({ ...date, zone: date.wall.includes("T") ? date.zone : "UTC" }, getDeviceTimezone());

  return {
    uid: named ? `${uid}${ONE_DATE_MARK}${named.toISOString()}` : uid,
    method,
    title:
      readProperty(eventLines, "SUMMARY") ||
      fallbackTitle?.trim() ||
      "Invitation",
    description: readProperty(eventLines, "DESCRIPTION") ?? undefined,
    location: readProperty(eventLines, "LOCATION") ?? undefined,
    start: readTime(lines, eventLines, "DTSTART"),
    end: readTime(lines, eventLines, "DTEND"),
    icsContent,
  };
}

export function extractMailCalendarInvite(input: {
  message?: JmapEmailMessage | null;
  attachments?: MailAttachment[] | null;
}): MailCalendarInvite | null {
  const subject = input.message?.subject ?? null;
  for (const { type, name, content } of input.attachments ?? []) {
    // The invitation is sent to the server whole, so text or a file that merely contains a calendar is not one.
    if (!isCalendarAttachmentMeta(type, name)) continue;
    let text: string;
    if (typeof content === "string") {
      text = content.trim();
    } else if (content instanceof ArrayBuffer || ArrayBuffer.isView(content)) {
      text = new TextDecoder().decode(content).trim();
    } else {
      continue;
    }
    const invite = parseMailCalendarInviteFromIcs(text, subject);
    if (invite) return invite;
  }
  return null;
}
