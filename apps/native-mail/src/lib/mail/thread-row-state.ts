import type { MailConversation } from "./conversation-thread";
import { hasDecryptedFile } from "@workspace/calendar-core";
import { messageHasVisibleAttachments } from "./message-security";
import type { JmapAttachment } from "./types";

export interface MailThreadRowState {
  unreadCount: number;
  hasAttachments: boolean;
  selectableIds: string[];
  selected: boolean;
}

// Companion-folder replies render in the row but cannot be selected, so a thread without selectable ids falls back to its latest message.
export function getThreadRowState(
  row: MailConversation,
  primaryMessageIds: Set<string>,
  selectedIds: Set<string>,
  decryptedAttachments: Record<string, JmapAttachment[]> = {},
): MailThreadRowState {
  const unreadCount = row.messages.filter(
    (entry) => primaryMessageIds.has(entry.id) && !entry.keywords?.["$seen"],
  ).length;
  const selectableIds = row.messageIds.filter((id) =>
    primaryMessageIds.has(id),
  );
  const selectedCount = selectableIds.filter((id) =>
    selectedIds.has(id),
  ).length;

  return {
    unreadCount,
    hasAttachments: row.messages.some((entry) =>
      messageHasVisibleAttachments(entry, hasDecryptedFile(decryptedAttachments[entry.id])),
    ),
    selectableIds,
    selected:
      selectedCount > 0 ||
      (selectableIds.length === 0 && selectedIds.has(row.latestMessage.id)),
  };
}
