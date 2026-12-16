"use client";

import type { ReactNode } from "react";
import { Archive, ChevronDown, Mail, MailOpen, Paperclip, RotateCcw, Star, Trash2 } from "lucide-react";
import { SimpleTooltip } from "@workspace/ui/components/ui/tooltip";
import { cn } from "@workspace/ui/lib/utils";
import { ContextDropdown, Icon, Icons, Size } from "@workspace/ui/solace";
import type { JmapEmailMessage } from "@/lib/mail/types";
import { formatAddress, formatMessageDate } from "../mail-helpers";
import { SenderAvatar } from "../mail-avatar";
import { getAllMessageLabels } from "@/lib/mail/mail-labels";
import { messageHasVisibleAttachments, resolveLabelDisplayColor, type TimeFormat } from "@workspace/calendar-core";
import {
  formatThreadSenders,
  getListPreviewSnippet,
  getSecondaryThreadMessages,
  getThreadAvatarSenders,
  type MessageListThreadRow,
} from "./message-list-utils";
import type {
  MessageListRowInteraction,
  MessageListRowMailboxActions,
  MessageListRowPresentation,
  MessageListRowShortcuts,
} from "./message-list-types";
import { MessageListRowContextMenu } from "./message-list-row-context-menu";

const MAX_LABEL_DOTS = 3;
const AVATAR_SIZE_CLASS = "size-[38px] shrink-0 max-md:size-11";

function MessageLabelDots({ labels }: { labels: { id: string; name: string; color: string }[] }) {
  return labels.slice(0, MAX_LABEL_DOTS).map((label) => (
    <span
      key={label.id}
      title={label.name}
      className="size-2 shrink-0 rounded-full"
      style={{ backgroundColor: resolveLabelDisplayColor(label.color) }}
    />
  ));
}

export type MessageListRowProps = {
  row: MessageListThreadRow;
  primaryIds: Set<string>;
  interaction: MessageListRowInteraction;
  presentation: MessageListRowPresentation;
  height?: number;
};

/** A day heading in the list; while selecting it checks or clears that day's conversations. */
export function MessageListDayHeader({
  label,
  selectionActive,
  allSelected,
  onToggleDay,
}: {
  label: string;
  selectionActive: boolean;
  allSelected: boolean;
  onToggleDay: (event: React.MouseEvent) => void;
}) {
  return (
    <div className="flex h-11 items-end justify-between px-3.5 pb-1.5 text-[13.5px] font-medium text-muted-foreground max-md:px-5 max-md:text-sm">
      <h2>{label}</h2>
      {selectionActive ? (
        <button
          type="button"
          onClick={onToggleDay}
          className="-mx-1.5 min-h-6 cursor-pointer rounded-md px-1.5 hover:bg-hover hover:text-foreground"
        >
          {allSelected ? "Clear" : "Select all"}
          <span className="sr-only"> from {label}</span>
        </button>
      ) : null}
    </div>
  );
}

type MessageListRowActionHandlers = {
  archive?: () => void;
  toggleRead?: () => void;
  toggleStar?: () => void;
  remove?: () => void;
};

/** The one-click actions a row offers, doing what its context menu does for the same conversation. */
function resolveRowActions(
  messageIds: string[],
  messageId: string,
  isRead: boolean,
  mailboxActions: MessageListRowMailboxActions,
  rowShortcuts: MessageListRowShortcuts,
): MessageListRowActionHandlers {
  const { onArchive, onMarkAsRead, onBulkMarkAsRead, onMarkAsUnread, onBulkMarkAsUnread, onToggleFlagged, onDelete, onBulkDelete } =
    mailboxActions;
  const bulk = messageIds.length > 1;
  const pick = (forAll?: (ids: string[]) => void, forOne?: (id: string) => void) =>
    bulk ? (forAll ? () => forAll(messageIds) : undefined) : forOne ? () => forOne(messageId) : undefined;
  return {
    archive: onArchive ? () => onArchive(messageIds) : undefined,
    toggleRead: isRead ? pick(onBulkMarkAsUnread, onMarkAsUnread) : pick(onBulkMarkAsRead, onMarkAsRead),
    toggleStar: onToggleFlagged ? () => onToggleFlagged(messageId) : undefined,
    remove: rowShortcuts.deleteIsPermanent ? undefined : pick(onBulkDelete, onDelete),
  };
}

function buildMessageListRowView({
  row,
  primaryIds,
  interaction,
  presentation,
}: MessageListRowProps) {
  const message = row.latestMessage;
  const { selectedMessageId, selectedIds, onSelect, onToggleSelect, onToggleThreadExpand } =
    interaction;
  const {
    labels,
    moveTargets,
    spamActions,
    rowShortcuts,
    display,
    threadUi,
    timeFormat,
    timezone,
    scheduledSendAtById,
    mailboxActions,
  } = presentation;
  const scheduledAt = scheduledSendAtById?.get(message.id);
  const dateLabel = scheduledAt
    ? `Scheduled · ${formatMessageDate(scheduledAt, timeFormat, timezone)}`
    : formatMessageDate(message.receivedAt, timeFormat, timezone);
  const selectedCount = row.messageIds.filter((id) => selectedIds.has(id)).length;
  const isRead =
    row.messages.filter((entry) => primaryIds.has(entry.id) && !entry.keywords?.["$seen"])
      .length === 0;
  const threaded = display.threadExpandEnabled && row.messages.length > 1;
  const hasAttachments = row.messages.some((entry) => messageHasVisibleAttachments(entry));
  const messageLabels = display.showLabelChips ? getAllMessageLabels(message, labels) : [];
  const isFlagged = row.messages.some((entry) => entry.keywords?.["$flagged"] === true);
  const senderLabel =
    row.messages.length > 1
      ? formatThreadSenders(row.messages)
      : formatAddress(message.from);
  const rowActions = resolveRowActions(row.messageIds, message.id, isRead, mailboxActions, rowShortcuts);
  return {
    row,
    message,
    avatarSenders: getThreadAvatarSenders(row.messages),
    onSelect,
    onToggleSelect,
    onToggleThreadExpand,
    labels,
    moveTargets,
    spamActions,
    timeFormat,
    timezone,
    mailboxActions,
    rowActions,
    hasRowActions: Object.values(rowActions).some(Boolean),
    selectedCount,
    dateLabel,
    isChecked: selectedCount === row.messageIds.length,
    isSelected: row.messageIds.includes(selectedMessageId ?? ""),
    isRead,
    isFlagged,
    hasAttachments,
    messageLabels,
    senderLabel,
    rowLabel: [
      senderLabel,
      message.subject || "(No subject)",
      dateLabel,
      hasAttachments ? "Has attachment" : null,
      isFlagged ? "Starred" : null,
      ...messageLabels.map((label) => label.name),
      isRead ? null : "Unread",
    ]
      .filter(Boolean)
      .join(", "),
    thread: threaded
      ? {
          id: row.id,
          expanded: threadUi.expandedThreads.has(row.id),
          loading: threadUi.loadingThreadIds.has(row.id),
        }
      : null,
    showThreadChildren: threaded && threadUi.expandedThreads.has(row.id),
    secondaryThreadMessages: getSecondaryThreadMessages(
      threadUi.expandedThreadMessages[row.id] ?? row.messages,
      message.id,
    ),
  };
}

type MessageListRowView = ReturnType<typeof buildMessageListRowView>;

/** Two overlapping avatars for a conversation with more than one sender, else the one sender. */
function MessageListRowAvatars({ senders }: { senders: MessageListRowView["avatarSenders"] }) {
  const [latest, other] = senders;
  if (!latest) return <span aria-hidden className={AVATAR_SIZE_CLASS} />;
  if (!other) return <SenderAvatar email={latest.email} name={latest.name} message={latest.message} className={AVATAR_SIZE_CLASS} />;
  return (
    <span aria-hidden className={cn("relative flex", AVATAR_SIZE_CLASS)}>
      <SenderAvatar email={latest.email} name={latest.name} message={latest.message} className="absolute top-0 left-0 size-[70%]" />
      <SenderAvatar
        email={other.email}
        name={other.name}
        message={other.message}
        className="absolute right-0 bottom-0 size-[70%] rounded-full ring-2 ring-background group-data-[marked]/row:ring-muted"
      />
    </span>
  );
}

function MessageListRowThreadCount({
  count,
  thread,
  onToggleThreadExpand,
}: {
  count: number;
  thread: NonNullable<MessageListRowView["thread"]>;
  onToggleThreadExpand: (threadId: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onToggleThreadExpand(thread.id);
      }}
      className="relative z-2 -my-1 -ml-1 max-md:-my-3 max-md:-ml-3 inline-flex h-6 min-w-6 shrink-0 cursor-pointer items-center justify-center gap-0.5 rounded-md px-1 text-[13px] text-muted-foreground tabular-nums hover:bg-[var(--bg-overlay-tertiary)] hover:text-foreground"
      aria-label={`Show ${count} thread messages`}
      aria-expanded={thread.expanded}
    >
      {count}
      {thread.loading ? (
        <RotateCcw aria-hidden className="size-3 animate-spin" strokeWidth={2} />
      ) : (
        <ChevronDown
          aria-hidden
          className={cn(
            "size-3 group-hover/row:block",
            thread.expanded ? "block rotate-180" : "hidden pointer-coarse:block",
          )}
          strokeWidth={2.25}
        />
      )}
    </button>
  );
}

/** The checkbox takes the avatar's place on the hovered or focused row and on checked rows; every other row keeps its avatar. */
function MessageListRowSelect({ view }: { view: MessageListRowView }) {
  const { row } = view;
  const checkbox = (
    <Icons
      color={view.isChecked ? "primary" : "secondary"}
      icon={view.isChecked ? Icon.CheckboxFilled : Icon.CheckboxEmpty}
      size={Size.MEDIUM}
    />
  );
  return (
    <button
      type="button"
      aria-label="Select message"
      aria-pressed={view.isChecked}
      onClick={(event) => view.onToggleSelect(event, row.messageIds)}
      className={cn(
        "group/select relative z-2 flex cursor-pointer items-center justify-center rounded-full",
        AVATAR_SIZE_CLASS,
      )}
    >
      {view.isChecked ? (
        checkbox
      ) : (
        <>
          <span className="flex group-hover/row:hidden group-focus-visible/select:hidden">
            <MessageListRowAvatars senders={view.avatarSenders} />
          </span>
          <span className="hidden group-hover/row:flex group-focus-visible/select:flex">{checkbox}</span>
        </>
      )}
    </button>
  );
}

function RowActionButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <SimpleTooltip content={label}>
      <button
        type="button"
        aria-label={label}
        onClick={(event) => {
          event.stopPropagation();
          onClick();
        }}
        className="relative z-2 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--icon-secondary)] transition-colors hover:bg-[var(--bg-overlay-tertiary)] hover:text-foreground"
      >
        {children}
      </button>
    </SimpleTooltip>
  );
}

/** Archive, read, star and delete in the date's place on a hovered or keyboard-focused row; the context menu keeps the rest. */
function MessageListRowActions({ view }: { view: MessageListRowView }) {
  const { archive, toggleRead, toggleStar, remove } = view.rowActions;
  return (
    <span className="-my-[5px] ml-auto hidden shrink-0 items-center gap-0.5 self-center group-hover/row:flex group-has-[:focus-visible]/row:flex">
      {archive ? (
        <RowActionButton label="Archive" onClick={archive}>
          <Archive aria-hidden className="size-[17px]" />
        </RowActionButton>
      ) : null}
      {toggleRead ? (
        <RowActionButton label={view.isRead ? "Mark as unread" : "Mark as read"} onClick={toggleRead}>
          {view.isRead ? <Mail aria-hidden className="size-[17px]" /> : <MailOpen aria-hidden className="size-[17px]" />}
        </RowActionButton>
      ) : null}
      {toggleStar ? (
        <RowActionButton label={view.isFlagged ? "Remove star" : "Star"} onClick={toggleStar}>
          <Star aria-hidden className={cn("size-[17px]", view.isFlagged && "fill-current text-accent")} />
        </RowActionButton>
      ) : null}
      {remove ? (
        <RowActionButton label="Delete" onClick={remove}>
          <Trash2 aria-hidden className="size-[17px]" />
        </RowActionButton>
      ) : null}
    </span>
  );
}

/** Sender and date over the subject, whose end holds the star, label dots and paperclip. */
function MessageListRowContent({ view }: { view: MessageListRowView }) {
  const { message, row } = view;
  const unread = !view.isRead;
  return (
    <div className="flex h-full items-center gap-3.5">
      <MessageListRowSelect view={view} />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-w-0 items-baseline gap-2 text-[15.5px] leading-[1.4] max-md:text-[17px] max-md:leading-[1.35]">
          <span className={cn("truncate text-foreground", unread ? "font-[680]" : "font-[550]")}>
            {view.senderLabel}
          </span>
          {view.thread ? (
            <MessageListRowThreadCount
              count={row.messages.length}
              thread={view.thread}
              onToggleThreadExpand={view.onToggleThreadExpand}
            />
          ) : null}
          <span
            className={cn(
              "ml-auto shrink-0 text-[13.5px] whitespace-nowrap tabular-nums max-md:text-sm",
              unread ? "font-semibold text-accent" : "text-muted-foreground",
              view.hasRowActions && "group-hover/row:hidden group-has-[:focus-visible]/row:hidden",
            )}
          >
            {view.dateLabel}
          </span>
          {view.hasRowActions ? <MessageListRowActions view={view} /> : null}
        </div>
        <div className="flex min-w-0 items-center gap-2.5 text-[14.5px] leading-[1.45] max-md:text-[15.5px]">
          <span
            className={cn(
              "min-w-0 truncate",
              unread ? "font-semibold text-foreground" : "text-[var(--text-secondary)]",
            )}
          >
            {message.subject || "(No subject)"}
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-[7px] text-muted-foreground empty:hidden">
            {view.isFlagged ? <Star aria-hidden className="size-3.5 fill-current text-accent" /> : null}
            <MessageLabelDots labels={view.messageLabels} />
            {view.hasAttachments ? <Paperclip aria-hidden className="size-[15px]" /> : null}
          </span>
        </div>
      </div>
    </div>
  );
}

export function MessageListRow(props: MessageListRowProps) {
  const view = buildMessageListRowView(props);
  const { message, row } = view;

  return (
    <>
      <ContextDropdown
        width={220}
        trigger={
        <div
          style={{ height: props.height }}
          data-marked={view.isChecked || view.isSelected || undefined}
          className="group/row relative box-border w-full cursor-pointer overflow-hidden rounded-[14px] px-3.5 text-left transition-colors duration-150 hover:bg-[var(--bg-cell-hover)] data-[marked]:bg-muted max-md:rounded-none max-md:px-[18px]"
        >
          {/* One real button covers the row; the row's own controls sit above it (z-2) so nothing nests inside a button. */}
          <button
            type="button"
            aria-label={view.rowLabel}
            aria-current={view.isSelected || undefined}
            onClick={() => view.onSelect(message.id)}
            className="absolute inset-0 z-1 cursor-pointer rounded-[inherit] focus-visible:-outline-offset-2"
          />
          <MessageListRowContent view={view} />
        </div>
        }
      >
      <MessageListRowContextMenu
        message={message}
        messageIds={row.messageIds}
        isRead={view.isRead}
        isFlagged={view.isFlagged}
        labels={view.labels}
        moveTargets={view.moveTargets}
        spamActions={view.spamActions}
        mailboxActions={view.mailboxActions}
      />
      </ContextDropdown>
      <MessageListRowThreadChildren
        visible={view.showThreadChildren}
        messages={view.secondaryThreadMessages}
        timeFormat={view.timeFormat}
        timezone={view.timezone}
        onSelect={view.onSelect}
      />
    </>
  );
}

function MessageListRowThreadChildren({
  visible,
  messages,
  timeFormat,
  timezone,
  onSelect,
}: {
  visible: boolean;
  messages: JmapEmailMessage[];
  timeFormat: TimeFormat;
  timezone?: string;
  onSelect: (id: string) => void;
}) {
  if (!visible) return null;
  // Lined up under the row's text; each line names who wrote it, since a thread shares one subject.
  return (
    <div className="mb-1.5 flex flex-col gap-1 pl-[58px] max-md:pl-[68px]">
      {messages.map((threadMsg) => {
        const threadRead = threadMsg.keywords?.["$seen"];
        const preview = getListPreviewSnippet(threadMsg);
        return (
          <button
            key={threadMsg.id}
            type="button"
            onClick={() => onSelect(threadMsg.id)}
            className="flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-[10px] px-2 pr-3.5 text-left text-[13.5px] transition-colors hover:bg-[var(--bg-cell-hover)] focus-visible:-outline-offset-2 pointer-coarse:min-h-11"
          >
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                threadRead ? "bg-transparent" : "bg-accent",
              )}
            >
              {threadRead ? null : <span className="sr-only">Unread</span>}
            </span>
            <span
              className={cn(
                "max-w-[45%] shrink-0 truncate text-foreground",
                threadRead ? null : "font-semibold",
              )}
            >
              {formatAddress(threadMsg.from)}
            </span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {preview || threadMsg.subject || "(No subject)"}
            </span>
            <span className="min-w-12 shrink-0 text-right text-muted-foreground tabular-nums whitespace-nowrap">
              {formatMessageDate(threadMsg.receivedAt, timeFormat, timezone)}
            </span>
          </button>
        );
      })}
    </div>
  );
}
