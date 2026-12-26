import { extractMessageBodies } from "./mail-message-bodies";
import type { JmapEmailMessage } from "./mail-jmap-types";

const EVENT_ID_LINE_REGEX =
  /\bEvent\s+ID\s*:\s*([A-Za-z0-9][A-Za-z0-9_.:-]{2,})\b/i;
const EVENT_QUERY_REGEX = /[?&]eventId=([^&#\s<>"']+)/i;
const SOLACE_REMINDER_SUBJECT_REGEX =
  /\b(?:encrypted event|event reminder|starting now)\b|\bin (?:\d+\s+minutes?|1 minute|1 hour|\d+\s+hours?(?: \d+ minutes?)?)\s*$/i;
const SOLACE_INVITATION_SUBJECT_REGEX = /\binvited you to\b/i;
/** The worker's `reminder_text` forms: "in 15 minutes", "in 2 hours", "in 1h 30m" and "starting now". */
const REMINDER_LEAD_TIME_REGEX =
  /\b(?:in\s+(?:(\d+)\s*h(?:ours?)?(?:\s+(\d+)\s*m(?:inutes?)?)?|(\d+)\s+minutes?)|starting now)\b/i;

export type CalendarEventLinkSource = {
  subject?: string | null;
  bodies?: Array<string | null | undefined>;
};

function cleanEventId(value: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(value).trim();
  } catch {
    decoded = value.trim();
  }
  let end = decoded.length;
  while (end > 0 && "),.;]".includes(decoded.charAt(end - 1))) end -= 1;
  const cleaned = decoded.slice(0, end);
  return cleaned.length > 0 ? cleaned : null;
}

export function getCalendarEventLinkSource(
  message: JmapEmailMessage,
  plaintext?: string | null,
): CalendarEventLinkSource {
  const { text, html } = extractMessageBodies(message);
  return {
    subject: message.subject,
    bodies: [
      plaintext ?? "",
      text ?? "",
      html ?? "",
      ...Object.values(message.bodyValues ?? {}).map((body) => body.value ?? ""),
    ],
  };
}

export function extractLinkedCalendarEventId(
  source: CalendarEventLinkSource,
): string | null {
  const candidates = [
    source.subject ?? "",
    ...(source.bodies ?? []),
  ];

  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }

    const lineMatch = EVENT_ID_LINE_REGEX.exec(candidate);
    if (lineMatch?.[1]) {
      return cleanEventId(lineMatch[1]);
    }

    const queryMatch = EVENT_QUERY_REGEX.exec(candidate);
    if (queryMatch?.[1]) {
      return cleanEventId(queryMatch[1]);
    }
  }

  return null;
}

export function isSolaceEventInvitationEmail(
  source: CalendarEventLinkSource,
): boolean {
  return SOLACE_INVITATION_SUBJECT_REGEX.test(source.subject ?? "");
}

export function isSolaceEventReminderEmail(
  source: CalendarEventLinkSource,
): boolean {
  if (isSolaceEventInvitationEmail(source)) {
    return false;
  }

  if (!extractLinkedCalendarEventId(source)) {
    return false;
  }

  const subject = source.subject ?? "";
  if (SOLACE_REMINDER_SUBJECT_REGEX.test(subject)) {
    return true;
  }

  const combinedBodies = (source.bodies ?? []).join("\n");
  return (
    EVENT_ID_LINE_REGEX.test(combinedBodies) &&
    /\bOpen\s+event\b/i.test(combinedBodies)
  );
}

export function extractReminderLeadMinutes(
  source: CalendarEventLinkSource,
): number | null {
  const candidates = [
    source.subject ?? "",
    ...(source.bodies ?? []),
  ];

  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }

    const match = REMINDER_LEAD_TIME_REGEX.exec(candidate);
    if (match) {
      return Number(match[1] ?? 0) * 60 + Number(match[2] ?? match[3] ?? 0);
    }
  }

  return null;
}
