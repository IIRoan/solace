import {
  buildForwardQuoteHtml,
  buildReplyQuoteHtml,
  FORWARDED_MESSAGE_HEADER,
  formatQuotedMailDate,
  formatReplyQuoteHeader,
  prepareQuotedComposeHtml,
  quotedMailBodies,
  resolveReplyRecipients,
  stripHtmlTags,
  type MailQuoteSource,
  type QuotedDateOptions,
} from "@workspace/calendar-core";
import { limitMailQuoteContent } from "@workspace/calendar-core/mail-mime-limits";
import type { JmapEmailMessage, MailAddress } from "./types";

export function prefixSubject(
  value: string | null | undefined,
  prefix: "Re:" | "Fwd:",
) {
  const normalized = value?.trim() || "(no subject)";
  return normalized.toLowerCase().startsWith(prefix.toLowerCase())
    ? normalized
    : `${prefix} ${normalized}`;
}

export function formatAddressList(addresses: MailAddress[] | undefined): string {
  return (addresses ?? [])
    .map((entry) => entry.email?.trim())
    .filter((value): value is string => Boolean(value))
    .join(", ");
}

function getReplyRecipients(
  message: JmapEmailMessage,
  currentUserEmail?: string | null,
): string {
  return resolveReplyRecipients({
    from: message.from,
    to: message.to,
    cc: message.cc,
    currentUserEmail,
  }).join(", ");
}

function messageText(message: JmapEmailMessage, decrypted?: MailQuoteSource): string {
  const bodies = limitMailQuoteContent(quotedMailBodies(message, decrypted));
  return bodies.text?.trim() || stripHtmlToText(bodies.html);
}

function replySender(message: JmapEmailMessage): string {
  return (
    message.from?.[0]?.name?.trim() ||
    message.from?.[0]?.email?.trim() ||
    "Unknown sender"
  );
}

/** The quoted message's own HTML (or its text as paragraphs), sanitized, with `cid:` images awaiting their download. */
function quotedHtml(message: JmapEmailMessage, decrypted?: MailQuoteSource): string {
  return prepareQuotedComposeHtml(limitMailQuoteContent(quotedMailBodies(message, decrypted)));
}

export function buildReplyHtml(
  message: JmapEmailMessage,
  dateOptions: QuotedDateOptions,
  decrypted?: MailQuoteSource,
): string {
  return buildReplyQuoteHtml({
    date: formatQuotedMailDate(message.receivedAt, dateOptions),
    sender: replySender(message),
    quoteHtml: quotedHtml(message, decrypted),
  });
}

export function buildForwardHtml(
  message: JmapEmailMessage,
  dateOptions: QuotedDateOptions,
  decrypted?: MailQuoteSource,
): string {
  return buildForwardQuoteHtml({
    from: getReplyRecipients(message) || "Unknown sender",
    date: formatQuotedMailDate(message.receivedAt, dateOptions),
    subject: message.subject?.trim() || "(no subject)",
    to: formatAddressList(message.to),
    cc: formatAddressList(message.cc),
    quoteHtml: quotedHtml(message, decrypted),
  });
}

export function buildReplyBody(
  message: JmapEmailMessage,
  dateOptions: QuotedDateOptions,
  decrypted?: MailQuoteSource,
): string {
  const sender = replySender(message);
  const receivedAt = formatQuotedMailDate(message.receivedAt, dateOptions);
  const source = messageText(message, decrypted);
  const quoted = `> ${source.replace(/\r?\n/g, "\n> ")}`;

  return `\n\n${formatReplyQuoteHeader(receivedAt, sender)}\n${quoted}`;
}

export function buildForwardBody(
  message: JmapEmailMessage,
  dateOptions: QuotedDateOptions,
  decrypted?: MailQuoteSource,
): string {
  const textBody = messageText(message, decrypted);
  const from = getReplyRecipients(message) || "Unknown sender";
  const to = formatAddressList(message.to);
  const cc = formatAddressList(message.cc);
  const date = formatQuotedMailDate(message.receivedAt, dateOptions);

  return [
    "",
    "",
    FORWARDED_MESSAGE_HEADER,
    `From: ${from}`,
    `Date: ${date}`,
    ...(to ? [`To: ${to}`] : []),
    ...(cc ? [`Cc: ${cc}`] : []),
    `Subject: ${message.subject?.trim() || "(no subject)"}`,
    "",
    textBody,
  ].join("\n");
}

function stripHtmlToText(html: string | null | undefined): string {
  if (!html) {
    return "";
  }

  return stripHtmlTags(html)
    .replace(/\s+/g, " ")
    .trim();
}
