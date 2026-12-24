import type { JmapEmailMessage, JmapMailbox } from "./mail-jmap-types";

const NO_ARCHIVE_ROLES = new Set(["archive", "junk", "spam", "trash"]);

/** Spam and Trash have their own way out, and Archive is where archived mail already is. */
export function canArchiveFromMailboxRole(
  role: string | null | undefined,
): boolean {
  return !NO_ARCHIVE_ROLES.has(role?.toLowerCase() ?? "");
}

export function getPrimaryMailboxId(
  mailboxes: readonly Pick<JmapMailbox, "id" | "role">[],
  role: string,
): string | null {
  return mailboxes.find((mailbox) => mailbox.role === role)?.id ?? null;
}

export function isDraftMessage(
  message: JmapEmailMessage,
  selectedMailboxId: string | null,
  mailboxes: JmapMailbox[],
): boolean {
  if (message.keywords?.["$draft"] === true) {
    return true;
  }

  const draftsMailboxId = getPrimaryMailboxId(mailboxes, "drafts");
  if (!draftsMailboxId) {
    return false;
  }

  if (selectedMailboxId === draftsMailboxId) {
    return true;
  }

  return Boolean(message.mailboxIds?.[draftsMailboxId]);
}

export function isSpamMailboxRole(role: string | null | undefined): boolean {
  const normalized = role?.toLowerCase() ?? "";
  return normalized === "junk" || normalized === "spam";
}

/** Whether any of a message's folders is Spam. */
export function isInSpam(
  message: Pick<JmapEmailMessage, "mailboxIds">,
  mailboxes: readonly Pick<JmapMailbox, "id" | "role">[],
): boolean {
  return mailboxes.some(({ id, role }) => isSpamMailboxRole(role) && message.mailboxIds?.[id] === true);
}

/** Mail in Spam, or put there by the server and thrown away since; elsewhere its owner wants it, although its `$junk` keyword stays behind. */
export function isUnwantedMail(
  message: Pick<JmapEmailMessage, "mailboxIds" | "keywords">,
  mailboxes: readonly Pick<JmapMailbox, "id" | "role">[],
): boolean {
  if (isInSpam(message, mailboxes)) return true;
  const roles = mailboxes.filter(({ id }) => message.mailboxIds?.[id]).map(({ role }) => role);
  return message.keywords?.$junk === true && (roles.length === 0 || roles.includes("trash"));
}

export function getMailboxDisplayName(
  mailbox: Pick<JmapMailbox, "name" | "role">,
): string {
  if (isSpamMailboxRole(mailbox.role)) {
    return "Spam";
  }
  return mailbox.name;
}
