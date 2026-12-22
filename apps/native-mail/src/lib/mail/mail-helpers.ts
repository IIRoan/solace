import type { JmapEmailMessage, JmapMailbox } from "./types";
import {
  formatClockTime,
  formatDateTimeLabel,
  resolveMessageReplyRecipients,
  resolveTimezone,
  isSpamMailboxRole,
  validateComposeRecipients,
  type TimeFormat,
} from "@workspace/calendar-core";

export {
  formatAddress,
  sortMessagesNewestFirst as sortMessagesByDate,
  formatThreadSenders,
  getMailboxDisplayName,
  getPrimaryMailboxId,
  isDraftMessage,
  isSpamMailboxRole,
} from "@workspace/calendar-core";

const MAILBOX_ROLE_ORDER: Record<string, number> = {
  inbox: 0,
  sent: 1,
  drafts: 2,
  archive: 3,
  junk: 4,
  spam: 4,
  trash: 5,
};

/** Sent and Drafts hold only what the account wrote, so no mail is moved into them. */
export function canMoveToMailboxRole(role: string | null | undefined): boolean {
  return !["sent", "drafts"].includes(role?.toLowerCase() ?? "");
}

/** Names the way back to Inbox after the folder the message is leaving. */
export function restoreToInboxLabel(role: string | null | undefined): string {
  if (isSpamMailboxRole(role)) return "Not spam";
  return role === "trash" ? "Restore to inbox" : "Move to inbox";
}

export type FormatMessageDateOptions = {
  timeFormat: TimeFormat;
  timezone?: string;
  style?: "compact" | "full";
};

// Keep the device calendar for year boundaries, including locales that do not use Gregorian years.
function dateComparisons(timeZone: string) {
  return {
    timeZone,
    day: new Intl.DateTimeFormat(undefined, { timeZone }),
    year: new Intl.DateTimeFormat(undefined, { timeZone, year: "numeric" }),
  };
}

let comparisons: ReturnType<typeof dateComparisons> | undefined;

export function formatMessageDate(
  receivedAt: string | undefined,
  options: FormatMessageDateOptions,
): string {
  if (!receivedAt) return "";
  const date = new Date(receivedAt);
  if (Number.isNaN(date.getTime())) return "";

  const timeZone = resolveTimezone(options.timezone);
  const localeOptions = { timeZone };

  if (options.style === "full") {
    return formatDateTimeLabel(date, timeZone, options.timeFormat);
  }

  if (comparisons?.timeZone !== timeZone) comparisons = dateComparisons(timeZone);
  const { day, year } = comparisons;
  const now = new Date();
  if (day.format(date) === day.format(now)) {
    return formatClockTime(date, timeZone, options.timeFormat);
  }

  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(year.format(date) === year.format(now) ? {} : { year: "numeric" }),
    ...localeOptions,
  });
}

export function isMessageRead(message: JmapEmailMessage): boolean {
  return message.keywords?.["$seen"] === true;
}

export function isMessageFlagged(message: JmapEmailMessage): boolean {
  return message.keywords?.["$flagged"] === true;
}

/** Keeps the first occurrence of each message id, preserving order. */
export function uniqueMessagesById(
  messages: JmapEmailMessage[],
): JmapEmailMessage[] {
  const seen = new Set<string>();
  return messages.filter((message) => {
    if (seen.has(message.id)) return false;
    seen.add(message.id);
    return true;
  });
}

/** Sorts mailboxes by JMAP sortOrder when set, then well-known roles, then name. */
export function sortMailboxes(mailboxes: JmapMailbox[]): JmapMailbox[] {
  const hasSortOrder = mailboxes.some((mailbox) => mailbox.sortOrder != null);
  return [...mailboxes].sort((a, b) => {
    if (hasSortOrder) {
      const aOrder = a.sortOrder ?? Number.MAX_SAFE_INTEGER;
      const bOrder = b.sortOrder ?? Number.MAX_SAFE_INTEGER;
      if (aOrder !== bOrder) return aOrder - bOrder;
    }
    const aRole = a.role ? (MAILBOX_ROLE_ORDER[a.role] ?? 50) : 60;
    const bRole = b.role ? (MAILBOX_ROLE_ORDER[b.role] ?? 50) : 60;
    if (aRole !== bRole) return aRole - bRole;
    return a.name.localeCompare(b.name);
  });
}

export function getMailboxIcon(mailbox: JmapMailbox): string {
  switch (mailbox.role) {
    case "inbox":
      return "inbox";
    case "sent":
      return "send";
    case "drafts":
      return "edit-3";
    case "archive":
      return "archive";
    case "junk":
    case "spam":
      return "alert-octagon";
    case "trash":
      return "trash-2";
    default:
      return "folder";
  }
}

export type ComposeValidationResult = {
  to: string[];
  cc: string[];
  bcc: string[];
  errors: {
    to?: string;
    subject?: string;
    recipients?: string;
  };
};

export function validateComposeInput(input: {
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
}): ComposeValidationResult {
  const validation = validateComposeRecipients({
    to: input.to,
    cc: input.cc,
    bcc: input.bcc,
    subject: input.subject,
  });

  return {
    to: validation.to.map((address) => address.email),
    cc: validation.cc.map((address) => address.email),
    bcc: validation.bcc.map((address) => address.email),
    errors: validation.errors,
  };
}

export function formatReplyAllRecipientFields(
  message: JmapEmailMessage,
  input: { fromEmail?: string | null; identities?: readonly { email: string }[] },
): { to: string; cc: string } {
  const recipients = resolveMessageReplyRecipients(message, {
    mode: "reply-all",
    ...input,
  });
  return {
    to: recipients.to.join(", "),
    cc: recipients.cc.join(", "),
  };
}
