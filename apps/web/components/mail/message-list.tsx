"use client";

import { canArchiveFromMailboxRole, createMailListDayLabeler, type KnownMailFiles, type TimeFormat } from "@workspace/calendar-core";
import type { MailFileSearch } from "@workspace/calendar-client/use-mail-files";
import { useLayoutEffect, useReducer, useRef, useState } from "react";
import { MOTION_EASING, slideFadeIn } from "@workspace/ui/lib/motion";
import type { JmapEmailMessage, JmapMailbox, LabelDef } from "@/lib/mail/types";
import {
  findSpamMailbox,
  isSpamMailboxRole,
  isTrashMailboxRole,
} from "@/lib/mail/mail-mailbox-roles";
import { MessageListBulkBar } from "./message-list/message-list-bulk-bar";
import { MessageListVirtualized } from "./message-list/message-list-virtualized";
import {
  initialMessageListState,
  messageListReducer,
  type MessageListAction,
  type MessageListState,
} from "./message-list/message-list-state";
import type {
  MessageListRowInteraction,
  MessageListRowMailboxActions,
  MessageListRowPresentation,
} from "./message-list/message-list-types";
import {
  buildMessageListItems,
  buildMessageListThreadRows,
} from "./message-list/message-list-utils";

const MOVE_EXCLUDED_ROLES = new Set(["sent", "drafts"]);
const EMPTY_RELATED_MESSAGES: JmapEmailMessage[] = [];
const EMPTY_LABELS: LabelDef[] = [];

/** Where the current mailbox lets messages go, and whether they can be reported as spam or rescued from it. */
function resolveMailboxActions(
  mailboxes: JmapMailbox[] | undefined,
  currentMailboxId: string | null | undefined,
  canReport: boolean,
  canRescue: boolean,
) {
  const role = mailboxes?.find((mailbox) => mailbox.id === currentMailboxId)?.role;
  const isInSpam = isSpamMailboxRole(role);
  const hasSpamMailbox = Boolean(findSpamMailbox(mailboxes ?? []));
  const moveTargets = (mailboxes ?? []).filter(
    (mailbox) =>
      mailbox.id !== currentMailboxId &&
      !MOVE_EXCLUDED_ROLES.has(mailbox.role?.toLowerCase() ?? ""),
  );
  return {
    moveTargets,
    canReportSpam: canReport && !isInSpam && !isTrashMailboxRole(role) && hasSpamMailbox,
    canNotSpam: canRescue && isInSpam,
    canArchive: canArchiveFromMailboxRole(role),
    deleteIsPermanent: isTrashMailboxRole(role),
  };
}

/** Opens a thread in place, showing messages held from an earlier visit at once while they refresh. */
function expandThread(
  threadId: string,
  state: MessageListState,
  dispatch: (action: MessageListAction) => void,
  onExpandThread: MessageListProps["onExpandThread"],
  cachedThreadMessages: MessageListProps["cachedThreadMessages"],
) {
  const isExpanded = state.expandedThreads.has(threadId);
  dispatch({ type: "toggleThread", threadId });
  if (isExpanded || !onExpandThread || state.expandedThreadMessages[threadId]) return;
  const held = cachedThreadMessages?.(threadId);
  if (held?.length) {
    dispatch({ type: "setThreadMessages", threadId, messages: held });
  } else {
    dispatch({ type: "setThreadLoading", threadId, loading: true });
  }
  void Promise.resolve(onExpandThread(threadId))
    .then((threadMessages) => {
      if (threadMessages && threadMessages.length > 0) {
        dispatch({ type: "setThreadMessages", threadId, messages: threadMessages });
      }
    })
    .catch(() => {
      // Non-critical
    })
    .finally(() => {
      dispatch({ type: "setThreadLoading", threadId, loading: false });
    });
}

export interface MessageListProps {
  messages: JmapEmailMessage[];
  /** Cross-mailbox messages (sent, etc.) used to augment thread grouping */
  relatedMessages?: JmapEmailMessage[];
  selectedMessageId: string | null;
  onSelect: (id: string) => void;
  mailboxes?: JmapMailbox[];
  currentMailboxId?: string | null;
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
  senderListActionFor?: MessageListRowMailboxActions["senderListActionFor"];
  onNotSpam?: (id: string) => void;
  onBulkReportSpam?: (ids: string[]) => void;
  onSetLabel?: (messageId: string, labelId: string, assigned: boolean) => void;
  labels?: LabelDef[];
  timeFormat: TimeFormat;
  timezone?: string;
  /** First day of the account's week, for the "Earlier this week" heading. */
  weekStartsOn?: number;
  scheduledSendAtById?: ReadonlyMap<string, string>;
  decryptedFiles?: KnownMailFiles;
  onLoadMore?: () => void;
  hasMore?: boolean;
  isLoadingMore?: boolean;
  loadMoreFailed?: boolean;
  fileSearch?: MailFileSearch;
  showLabelChips?: boolean;
  threadExpandEnabled?: boolean;
  onExpandThread?: (threadId: string) => Promise<JmapEmailMessage[]> | void;
  /** Messages of a thread expanded before, shown at once while `onExpandThread` refreshes them. */
  cachedThreadMessages?: (threadId: string) => JmapEmailMessage[] | undefined;
  /** Keep search relevance order instead of re-sorting threads by date. */
  preserveMessageOrder?: boolean;
}

export function MessageList({
  messages,
  relatedMessages = EMPTY_RELATED_MESSAGES,
  selectedMessageId,
  onSelect,
  mailboxes,
  currentMailboxId,
  onDelete,
  onMove,
  onArchive,
  onMarkAsUnread,
  onMarkAsRead,
  onBulkDelete,
  onBulkMove,
  onBulkMarkAsUnread,
  onBulkMarkAsRead,
  onToggleFlagged,
  onReportSpam,
  senderListActionFor,
  onNotSpam,
  onBulkReportSpam,
  onSetLabel,
  labels = EMPTY_LABELS,
  timeFormat,
  timezone,
  weekStartsOn = 1,
  scheduledSendAtById,
  decryptedFiles,
  onLoadMore,
  hasMore,
  isLoadingMore,
  loadMoreFailed,
  fileSearch,
  showLabelChips = true,
  threadExpandEnabled = true,
  onExpandThread,
  cachedThreadMessages,
  preserveMessageOrder = false,
}: MessageListProps) {
  const [state, dispatch] = useReducer(
    messageListReducer,
    initialMessageListState,
  );
  const barRef = useRef<HTMLDivElement>(null);
  // Day headings are counted from when this mailbox opened; switching mailboxes remounts the list.
  const [openedAt] = useState(() => new Date());

  const { moveTargets, canReportSpam, canNotSpam, canArchive, deleteIsPermanent } = resolveMailboxActions(
    mailboxes,
    currentMailboxId,
    Boolean(onReportSpam),
    Boolean(onNotSpam),
  );

  const threadRows = buildMessageListThreadRows(
    messages,
    relatedMessages,
    preserveMessageOrder,
  );
  // Search results keep relevance order, so only date-ordered lists sit under day headings.
  const dayLabel = preserveMessageOrder ? null : createMailListDayLabeler(openedAt, timezone, weekStartsOn);
  const items = buildMessageListItems(
    threadRows,
    dayLabel ? (row) => dayLabel(row.latestMessage.receivedAt) : null,
  );
  const visibleIds = new Set(threadRows.flatMap((row) => row.messageIds));
  // Filters, labels and search hide rows without clearing selection; bulk actions must only hit shown messages.
  const bulkIds = Array.from(state.selectedIds).filter((id) => visibleIds.has(id));
  const selectedIds = new Set(bulkIds);
  const hasBulkSelection = bulkIds.length > 0;
  const primaryIds = new Set(messages.map((message) => message.id));

  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar || !hasBulkSelection) return;
    const enter = slideFadeIn(bar, { y: 8 }, {
      duration: 220,
      easing: MOTION_EASING.soft,
    });
    return () => enter?.cancel();
  }, [hasBulkSelection]);


  const handleToggleSelect = (event: React.MouseEvent, ids: string[]) => {
    event.stopPropagation();
    dispatch({ type: "toggleSelect", ids });
  };

  const handleToggleThreadExpand = (threadId: string) =>
    expandThread(threadId, state, dispatch, onExpandThread, cachedThreadMessages);

  if (messages.length === 0 && !hasMore && !fileSearch?.isReading) {
    return (
      <div className="flex flex-1 items-center justify-center p-8">
        <p className="text-sm text-muted-foreground">No messages</p>
      </div>
    );
  }

  const interaction: MessageListRowInteraction = {
    selectedMessageId,
    selectedIds,
    onSelect,
    onToggleSelect: handleToggleSelect,
    onToggleThreadExpand: handleToggleThreadExpand,
  };
  const archive = canArchive ? onArchive : undefined;
  const presentation: MessageListRowPresentation = {
    labels,
    moveTargets,
    spamActions: { canReportSpam, canNotSpam },
    deleteIsPermanent,
    display: { showLabelChips, threadExpandEnabled },
    threadUi: {
      expandedThreads: state.expandedThreads,
      expandedThreadMessages: state.expandedThreadMessages,
      loadingThreadIds: state.isLoadingThread,
    },
    timeFormat,
    timezone,
    scheduledSendAtById,
    decryptedFiles,
    mailboxActions: {
      onDelete,
      onMove,
      onArchive: archive,
      onMarkAsUnread,
      onMarkAsRead,
      onBulkDelete,
      onBulkMove,
      onBulkMarkAsUnread,
      onBulkMarkAsRead,
      onToggleFlagged,
      onReportSpam,
      senderListActionFor,
      onNotSpam,
      onSetLabel,
    },
  };

  return (
    <div className="@container/list relative flex min-h-0 flex-1 flex-col">
      <MessageListVirtualized
        items={items}
        primaryIds={primaryIds}
        interaction={interaction}
        presentation={presentation}
        pagination={{ hasMore, isLoadingMore, loadMoreFailed, onLoadMore, fileSearch }}
        selectionActive={hasBulkSelection}
      />
      {hasBulkSelection ? (
        <MessageListBulkBar
          barRef={barRef}
          messageIds={bulkIds}
          allMessageIds={messages.map((message) => message.id)}
          moveTargets={moveTargets}
          canReportSpam={canReportSpam}
          bulkActionsOpen={state.bulkActionsOpen}
          onBulkActionsOpenChange={(open) =>
            dispatch({ type: "setBulkActionsOpen", open })
          }
          onClearSelection={() => dispatch({ type: "clearSelection" })}
          onSelectAll={() =>
            dispatch({
              type: "selectAll",
              ids: messages.map((message) => message.id),
            })
          }
          onBulkMarkAsRead={onBulkMarkAsRead}
          onBulkMarkAsUnread={onBulkMarkAsUnread}
          onBulkDelete={onBulkDelete}
          onBulkReportSpam={onBulkReportSpam}
          onBulkMove={onBulkMove}
          onBulkArchive={archive}
        />
      ) : null}
    </div>
  );
}
