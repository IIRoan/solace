import type { JmapEmailMessage, MailAddress } from "./mail-jmap-types";
import product from "./product-info.json";

export type ParsedMailAddress = {
  email: string;
  name?: string;
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+$/;

function isValidParsedEmailAddress(email: string): boolean {
  if (!EMAIL_PATTERN.test(email)) return false;
  const domain = email.slice(email.indexOf("@") + 1);
  const dot = domain.indexOf(".", 1);
  return dot !== -1 && dot < domain.length - 1;
}

export function normalizeEmailAddress(value: string): string {
  return value.trim().toLowerCase();
}

/** Parses `Name <email@example.com>` or a bare address, mirroring the webmail JMAP client. */
export function parseRecipientString(value: string): ParsedMailAddress {
  const trimmed = value.trim();
  // The name excludes "<" so it cannot overlap the spaces before it; `(.+?)\s*<` backtracked quadratically on hostile input.
  const angleMatch = trimmed.match(/^([^<]+)<([^<>]+)>$/);
  if (angleMatch) {
    const name = angleMatch[1]?.trim();
    const email = normalizeEmailAddress(angleMatch[2] ?? "");
    return name ? { name, email } : { email };
  }

  return { email: normalizeEmailAddress(trimmed) };
}

/** Comma- or semicolon-separated recipients as trimmed, non-empty tokens, display names kept. */
export function splitRecipientList(raw: string): string[] {
  return raw.split(/[,;]+/).flatMap((entry) => entry.trim() || []);
}

/** A recipient field as the finished addresses before its last separator and the one still being typed. */
export function splitRecipientField(value: string): { tokens: string[]; draft: string } {
  const separatorIndex = Math.max(value.lastIndexOf(","), value.lastIndexOf(";"));
  if (separatorIndex < 0) return { tokens: [], draft: value };
  return {
    tokens: splitRecipientList(value.slice(0, separatorIndex)),
    draft: value.slice(separatorIndex + 1).trimStart(),
  };
}

export function joinRecipientField(tokens: readonly string[], draft: string): string {
  return tokens.length > 0 ? `${tokens.join(", ")}, ${draft}` : draft;
}

export function parseAddressList(raw: string): ParsedMailAddress[] {
  const seen = new Set<string>();
  const result: ParsedMailAddress[] = [];

  for (const token of splitRecipientList(raw)) {
    const parsed = parseRecipientString(token);
    if (!parsed.email || seen.has(parsed.email)) continue;

    seen.add(parsed.email);
    result.push(parsed);
  }

  return result;
}

export function isValidEmailAddress(value: string): boolean {
  return isValidParsedEmailAddress(parseRecipientString(value).email);
}

export const RESERVED_SYSTEM_LOCAL_PARTS = new Set([
  "admin",
  "administrator",
  "root",
  "postmaster",
  "hostmaster",
  "abuse",
  "noreply",
  "no-reply",
  "no_reply",
  "donotreply",
  "do-not-reply",
  "do_not_reply",
  "mailer-daemon",
  "mailerdaemon",
  "alert",
  "alerts",
  "system",
  "security",
]);

const AUTOMATED_LOCAL_PARTS = new Set([
  "admin",
  "administrator",
  "root",
  "system",
  "security",
  "hostmaster",
  "abuse",
  "noreply",
  "no-reply",
  "no_reply",
  "donotreply",
  "do-not-reply",
  "do_not_reply",
  "mailer-daemon",
  "mailerdaemon",
  "postmaster",
  "bounce",
  "bounces",
  "notifications",
  "notification",
  "notify",
  "alerts",
  "alert",
]);

/** Machine inboxes (noreply, bounce, mailer-daemon, admin) — not people you contact. */
export function isAutomatedMailAddress(value: string): boolean {
  const email = normalizeEmailAddress(parseRecipientString(value).email);
  const local = email.split("@")[0] ?? "";
  const base = (local.split("+")[0] ?? local).replace(/[._]/g, "-");
  if (!base) return false;
  if (AUTOMATED_LOCAL_PARTS.has(base) || AUTOMATED_LOCAL_PARTS.has(local)) {
    return true;
  }
  return base.includes("noreply") || base.includes("no-reply");
}

/** Administrative, system, and machine addresses that must never be invited, provisioned, or used in normal-user queries. */
export function isReservedSystemEmail(
  value: string,
  systemDomain?: string | null,
): boolean {
  if (!value || typeof value !== "string") return false;
  const normalized = normalizeEmailAddress(parseRecipientString(value).email);
  if (!normalized) return false;

  const atIndex = normalized.lastIndexOf("@");
  if (atIndex <= 0) return false;

  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  const baseLocal = (local.split("+")[0] ?? local).replace(/[._]/g, "-");

  if (
    normalized === "admin@solace.onl" ||
    (baseLocal === "admin" && (domain === "solace.onl" || domain.endsWith(".solace.onl")))
  ) {
    return true;
  }

  const configuredDomain = systemDomain?.trim().toLowerCase();
  const isSystemDomain = !configuredDomain
    ? domain === "solace.onl" || domain.endsWith(".solace.onl")
    : domain === configuredDomain || domain.endsWith(`.${configuredDomain}`);

  if (
    isSystemDomain &&
    (RESERVED_SYSTEM_LOCAL_PARTS.has(baseLocal) || RESERVED_SYSTEM_LOCAL_PARTS.has(local))
  ) {
    return true;
  }

  if (
    baseLocal === "admin" ||
    baseLocal === "postmaster" ||
    baseLocal === "mailer-daemon" ||
    baseLocal === "mailerdaemon" ||
    baseLocal === "noreply" ||
    baseLocal === "no-reply" ||
    baseLocal === "root"
  ) {
    return true;
  }

  return false;
}

export type ComposeRecipientValidation = {
  to: ParsedMailAddress[];
  cc: ParsedMailAddress[];
  bcc: ParsedMailAddress[];
  errors: {
    to?: string;
    subject?: string;
    recipients?: string;
  };
};

export function validateComposeRecipients(input: {
  to: string;
  cc?: string;
  bcc?: string;
  subject?: string;
}): ComposeRecipientValidation {
  const to = parseAddressList(input.to);
  const cc = parseAddressList(input.cc ?? "");
  const bcc = parseAddressList(input.bcc ?? "");
  const errors: ComposeRecipientValidation["errors"] = {};

  if (to.length === 0) {
    errors.to = "Enter at least one recipient email address.";
  }

  const invalid = [...to, ...cc, ...bcc].filter(
    (address) => !isValidParsedEmailAddress(address.email),
  );
  if (invalid.length > 0) {
    const label = invalid[0]?.name
      ? `${invalid[0].name} <${invalid[0].email}>`
      : invalid[0]?.email;
    errors.recipients = `Invalid email address: ${label}`;
  }

  if (input.subject !== undefined && !input.subject.trim()) {
    errors.subject = "Enter a subject line.";
  }

  return { to, cc, bcc, errors };
}

/** Send needs valid recipients, a subject, and a message body or attachment. */
export function canSendCompose(input: {
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  bodyText: string;
  attachmentCount: number;
}): boolean {
  const { to, errors } = validateComposeRecipients(input);
  const hasContent =
    input.bodyText.trim().length > 0 || input.attachmentCount > 0;
  return (
    to.length > 0 &&
    !errors.to &&
    !errors.recipients &&
    !errors.subject &&
    hasContent
  );
}

export function parsedAddressesToEmails(
  addresses: ParsedMailAddress[],
): string[] {
  return addresses.map((address) => address.email);
}

export function getEmailDomain(value: string): string | null {
  const normalized = normalizeEmailAddress(parseRecipientString(value).email);
  const atIndex = normalized.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === normalized.length - 1) {
    return null;
  }

  return normalized.slice(atIndex + 1);
}

/** The API named a mail domain this build does not trust, so Mail never decides encryption from it. */
export class UntrustedMailDomainError extends Error {
  constructor() {
    super(
      "The server named a mail domain Solace doesn't use, so Mail stays closed to keep your mail encrypted.",
    );
    this.name = "UntrustedMailDomainError";
  }
}

// React Native's URL has no `hostname`, so the host is read with a pattern; anything it cannot read counts as production.
const API_HOST_PATTERN =
  /^https?:\/\/(\[[^\]]+\]|[^/?#:@\s]+)(?::\d+)?(?:[/?#]|$)/i;

/** For what the reader says about a sender; encryption decisions use the domain `pinSolaceMailDomain` returns. */
export function isSolaceMailAddress(value: string | null | undefined): boolean {
  const domain = getEmailDomain(value ?? "");
  return domain === product.mailDomain || domain === product.testMailDomain;
}

/** The mailbox behind a Solace address: its plus addresses share one mailbox and one key. Other providers' addresses stay as they are. */
export function solaceMailboxAddress(value: string): string {
  const email = normalizeEmailAddress(value);
  const plus = email.indexOf("+");
  // Found by position, because a pattern takes quadratic time on a long run of plus signs.
  return plus >= 0 && isSolaceMailAddress(email) ? email.slice(0, plus) + email.slice(email.indexOf("@", plus)) : email;
}

/** The mail domain encryption decisions use: a solace.onl API may name only solace.onl, other APIs also the test domain. */
export function pinSolaceMailDomain(
  configured: string,
  apiBaseUrl: string,
): string {
  const domain = configured.trim().toLowerCase();
  const host = API_HOST_PATTERN.exec(apiBaseUrl.trim())?.[1]
    ?.toLowerCase()
    .replace(/\.$/, "");
  const production =
    !host ||
    host === product.mailDomain ||
    host.endsWith(`.${product.mailDomain}`);
  const trusted = production
    ? [product.mailDomain]
    : [product.mailDomain, product.testMailDomain];
  if (!trusted.includes(domain)) throw new UntrustedMailDomainError();
  return domain;
}

/** True only when every recipient is on the configured Solace domain. */
export function shouldEncryptOutgoingMail(
  recipients: string[],
  internalDomain: string | null | undefined,
): boolean {
  const domain = internalDomain?.trim().toLowerCase();
  if (!domain || recipients.length === 0) {
    return false;
  }

  return recipients.every(
    (recipient) => getEmailDomain(recipient) === domain,
  );
}

export function isStalwartEncryptOnAppendEnabled(
  accountSettings: Record<string, unknown> | null | undefined,
): boolean {
  const encryptionAtRest = accountSettings?.encryptionAtRest;
  if (!encryptionAtRest || typeof encryptionAtRest !== "object") {
    return false;
  }

  return (
    (encryptionAtRest as { encryptOnAppend?: boolean }).encryptOnAppend === true
  );
}

type ReplyAddress = {
  email?: string | null;
};

export type ReplyRecipientsInput = {
  from?: ReplyAddress[] | null;
  replyTo?: ReplyAddress[] | null;
  to?: ReplyAddress[] | null;
  cc?: ReplyAddress[] | null;
  currentUserEmail?: string | null;
  /** All addresses the user sends from; never replied to. */
  identityEmails?: readonly string[];
  /** Other addresses never replied to, such as the SimpleLogin alias the message arrived on. */
  excludeEmails?: readonly string[];
};

function createReplyCollector(input: ReplyRecipientsInput) {
  const self = new Set(
    [input.currentUserEmail, ...(input.identityEmails ?? [])]
      .filter((email): email is string => Boolean(email?.trim()))
      .map(solaceMailboxAddress),
  );
  const isSelf = (email: string) => self.has(solaceMailboxAddress(email));
  const excluded = new Set((input.excludeEmails ?? []).map(normalizeEmailAddress));

  const collect = (entries: (ReplyAddress[] | null | undefined)[]): string[] => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const entry of entries.flatMap((group) => group ?? [])) {
      const email = entry.email?.trim();
      if (!email) continue;
      const normalized = normalizeEmailAddress(email);
      if (isSelf(normalized) || excluded.has(normalized) || seen.has(normalized)) continue;
      seen.add(normalized);
      list.push(normalized);
    }
    return list;
  };

  const sentByUser = (input.from ?? []).some(
    (entry) => entry.email?.trim() && isSelf(entry.email),
  );

  /** Reply-To wins over From, as in RFC 5322 and Proton; empty for the user's own message. */
  const senderTargets = (): string[] => {
    if (sentByUser) return [];
    const replyTo = collect([input.replyTo]);
    return replyTo.length > 0 ? replyTo : collect([input.from]);
  };

  return { collect, senderTargets };
}

/** Reply to Reply-To, else the sender, minus self; on your own message, fall back to its To + Cc so the conversation continues. */
export function resolveReplyRecipients(input: ReplyRecipientsInput): string[] {
  const { collect, senderTargets } = createReplyCollector(input);
  const targets = senderTargets();
  return targets.length > 0 ? targets : collect([input.to, input.cc]);
}

export type ReplyAllRecipients = {
  to: string[];
  cc: string[];
};

/** Reply all: To is the reply target and Cc is To + Cc minus self, excluded addresses and To; on your own message, To and Cc are kept minus self. */
export function resolveReplyAllRecipients(input: ReplyRecipientsInput): ReplyAllRecipients {
  const { collect, senderTargets } = createReplyCollector(input);
  const targets = senderTargets();
  const to = targets.length > 0 ? targets : collect([input.to]);
  const toSet = new Set(to);
  const cc = collect(targets.length > 0 ? [input.to, input.cc] : [input.cc]).filter(
    (email) => !toSet.has(email),
  );
  return { to, cc };
}

export function formatThreadSenders(messages: JmapEmailMessage[]): string {
  const uniqueSenders = Array.from(
    new Set(messages.map((message) => formatAddress(message.from))),
  );

  if (uniqueSenders.length <= 2) {
    return uniqueSenders.join(", ");
  }

  return `${uniqueSenders.slice(0, 2).join(", ")} +${uniqueSenders.length - 2}`;
}

export function formatAddress(addresses: MailAddress[] | undefined): string {
  const first = addresses?.[0];
  if (!first) return "Unknown";
  return first.name?.trim() || first.email;
}

export function formatAddressFull(
  addresses: MailAddress[] | undefined,
  maxCount = 3,
): string {
  if (!addresses?.length) return "Unknown";
  const formatted = addresses.slice(0, maxCount).map((a) => {
    const name = a.name?.trim();
    return name ? `${name} <${a.email}>` : a.email;
  });
  const rest = addresses.length - maxCount;
  if (rest > 0) formatted.push(`+${rest} more`);
  return formatted.join(", ");
}
