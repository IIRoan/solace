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

export function getMailboxDisplayName(
  mailbox: Pick<JmapMailbox, "name" | "role">,
): string {
  if (isSpamMailboxRole(mailbox.role)) {
    return "Spam";
  }
  return mailbox.name;
}
