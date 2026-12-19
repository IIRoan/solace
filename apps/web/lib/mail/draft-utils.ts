import { getPrimaryMailboxId, type JmapMailbox } from "@workspace/calendar-core";

export { isDraftMessage } from "@workspace/calendar-core";

export function getDraftsMailboxId(mailboxes: JmapMailbox[]): string | null {
  return getPrimaryMailboxId(mailboxes, "drafts");
}
