"use client";

import {
  Dropdown,
  DropdownItem,
  DropdownSection,
  FilledVariant,
  Icon,
  IconButton,
  Size,
  Type,
  WarmTooltipGroup,
} from "@workspace/ui/solace";
import type { JmapMailbox } from "@/lib/mail/types";
import { getMailboxDisplayName } from "@/lib/mail/mail-mailbox-roles";

type MessageListBulkBarProps = {
  barRef: React.RefObject<HTMLDivElement | null>;
  messageIds: string[];
  allMessageIds: string[];
  moveTargets: JmapMailbox[];
  canReportSpam: boolean;
  bulkActionsOpen: boolean;
  onBulkActionsOpenChange: (open: boolean) => void;
  onClearSelection: () => void;
  onSelectAll: () => void;
  onBulkMarkAsRead?: (ids: string[]) => void;
  onBulkMarkAsUnread?: (ids: string[]) => void;
  onBulkDelete?: (ids: string[]) => void;
  onBulkReportSpam?: (ids: string[]) => void;
  onBulkMove?: (ids: string[], targetMailboxId: string) => void;
  onBulkArchive?: (ids: string[]) => void;
};

const ICON_BUTTON = {
  size: Size.MEDIUM,
  type: Type.TERTIARY,
  variant: FilledVariant.UNFILLED,
} as const;

function BarMoveMenu({
  moveTargets,
  open,
  onOpenChange,
  onMove,
}: {
  moveTargets: JmapMailbox[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMove: (mailboxId: string) => void;
}) {
  if (moveTargets.length === 0) return null;
  return (
    <Dropdown
      open={open}
      onOpenChange={onOpenChange}
      align="center"
      side="top"
      width={208}
      trigger={<IconButton {...ICON_BUTTON} icon={Icon.MoveMailbox} onClick={() => undefined} tooltip="Move to" />}
    >
      <DropdownSection label="Move to">
        {moveTargets.map((mailbox) => (
          <DropdownItem
            key={mailbox.id}
            icon={Icon.Folder}
            label={getMailboxDisplayName(mailbox)}
            onSelect={() => onMove(mailbox.id)}
          />
        ))}
      </DropdownSection>
    </Dropdown>
  );
}

export function MessageListBulkBar({
  barRef,
  messageIds,
  allMessageIds,
  moveTargets,
  canReportSpam,
  bulkActionsOpen,
  onBulkActionsOpenChange,
  onClearSelection,
  onSelectAll,
  onBulkMarkAsRead,
  onBulkMarkAsUnread,
  onBulkDelete,
  onBulkReportSpam,
  onBulkMove,
  onBulkArchive,
}: MessageListBulkBarProps) {
  const checked = new Set(messageIds);
  const allSelected = allMessageIds.every((id) => checked.has(id));
  const finish = (bulk?: (ids: string[]) => void) => {
    bulk?.(messageIds);
    onClearSelection();
    onBulkActionsOpenChange(false);
  };

  // Floats over the bottom of the list so it never pushes the rows down.
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex justify-center px-3">
      <WarmTooltipGroup lean={8}>
        <div
          ref={barRef}
          className="pointer-events-auto flex max-w-full min-w-0 items-center gap-0.5 rounded-card border border-[var(--border-secondary)] bg-[var(--bg-l3-solid)] p-1.5 shadow-[var(--shadow-l2)]"
        >
          <IconButton
            {...ICON_BUTTON}
            icon={allSelected ? Icon.CheckboxFilled : Icon.CheckboxEmpty}
            onClick={allSelected ? onClearSelection : onSelectAll}
            tooltip={allSelected ? "Clear selection" : "Select all"}
          />
          {/* A narrow list has room for the count only; the word stays for screen readers. */}
          <span className="mr-1.5 ml-0.5 shrink-0 text-[14px] font-medium whitespace-nowrap text-foreground tabular-nums">
            {messageIds.length}
            <span className="@max-[440px]/list:sr-only"> selected</span>
          </span>
          {onBulkArchive ? (
            <IconButton {...ICON_BUTTON} icon={Icon.Archive} onClick={() => finish(onBulkArchive)} tooltip="Archive" />
          ) : null}
          <IconButton {...ICON_BUTTON} icon={Icon.EnvelopeRead} onClick={() => finish(onBulkMarkAsRead)} tooltip="Mark as read" />
          <IconButton
            {...ICON_BUTTON}
            icon={Icon.EnvelopeUnread}
            onClick={() => finish(onBulkMarkAsUnread)}
            tooltip="Mark as unread"
          />
          <BarMoveMenu
            moveTargets={moveTargets}
            open={bulkActionsOpen}
            onOpenChange={onBulkActionsOpenChange}
            onMove={(mailboxId) => finish((ids) => onBulkMove?.(ids, mailboxId))}
          />
          {canReportSpam && onBulkReportSpam ? (
            <IconButton {...ICON_BUTTON} icon={Icon.Spam} onClick={() => finish(onBulkReportSpam)} tooltip="Report spam" />
          ) : null}
          <IconButton
            {...ICON_BUTTON}
            type={Type.DESTRUCTIVE}
            icon={Icon.Trash}
            onClick={() => finish(onBulkDelete)}
            tooltip="Delete"
          />
          <span aria-hidden className="mx-1 h-4 w-px bg-[var(--border-secondary)]" />
          <IconButton {...ICON_BUTTON} icon={Icon.Close} onClick={onClearSelection} tooltip="Clear selection" />
        </div>
      </WarmTooltipGroup>
    </div>
  );
}
