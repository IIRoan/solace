import type { MailFileSearch } from "@workspace/calendar-client/use-mail-files";
import type { KnownMailFiles, TimeFormat } from "@workspace/calendar-core";
import type { JmapEmailMessage, JmapMailbox, LabelDef } from "@/lib/mail/types";

export type MessageListSpamActions = {
  canReportSpam: boolean;
  canNotSpam: boolean;
};

export type MessageListDisplayOptions = {
  showLabelChips: boolean;
  threadExpandEnabled: boolean;
};

export type MessageListPaginationState = {
  hasMore?: boolean;
  isLoadingMore?: boolean;
  /** The last page could not be read, so the list asks again when it is scrolled and not by itself. */
  loadMoreFailed?: boolean;
  onLoadMore?: () => void;
  fileSearch?: MailFileSearch;
};

export type MessageListThreadUiState = {
  expandedThreads: Set<string>;
  expandedThreadMessages: Record<string, JmapEmailMessage[]>;
  loadingThreadIds: Set<string>;
};

export type MessageListRowMailboxActions = {
  onDelete?: (id: string) => void;
  onMove?: (id: string, targetMailboxId: string) => void;
  onArchive?: (ids: string[]) => void;
  onMarkAsUnread?: (id: string) => void;
  onMarkAsRead?: (id: string) => void;
  onBulkDelete?: (ids: string[]) => void;
  onBulkMove?: (ids: string[], targetMailboxId: string) => void;
  onBulkMarkAsUnread?: (ids: string[]) => void;
  onBulkMarkAsRead?: (ids: string[]) => void;
  onToggleFlagged?: (id: string) => void;
  onReportSpam?: (id: string) => void;
  /** Opens blocking or allowing for a message's sender; undefined for the user's own mail. */
  senderListActionFor?: (message: JmapEmailMessage) => (() => void) | undefined;
  onNotSpam?: (id: string) => void;
  onSetLabel?: (messageId: string, labelId: string, assigned: boolean) => void;
};

export type MessageListRowInteraction = {
  selectedMessageId: string | null;
  selectedIds: Set<string>;
  onSelect: (id: string) => void;
  onToggleSelect: (event: React.MouseEvent, ids: string[]) => void;
  onToggleThreadExpand: (threadId: string) => void;
};

export type MessageListRowPresentation = {
  labels: LabelDef[];
  moveTargets: JmapMailbox[];
  spamActions: MessageListSpamActions;
  /** In Trash, delete destroys the mail with no undo, so the row offers no one-click delete there. */
  deleteIsPermanent: boolean;
  display: MessageListDisplayOptions;
  threadUi: MessageListThreadUiState;
  timeFormat: TimeFormat;
  timezone?: string;
  /** Sealed copies of pending scheduled sends, by email id. */
  scheduledSendAtById?: ReadonlyMap<string, string>;
  /** Encrypted messages this device decrypted and found a file in. */
  decryptedFiles?: KnownMailFiles;
  mailboxActions: MessageListRowMailboxActions;
};
