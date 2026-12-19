"use client";

import { Star } from "lucide-react";
import { Icon, WarmTooltipGroup } from "@workspace/ui/solace";
import { cn } from "@workspace/ui/lib/utils";
import type {
  MessageReaderController,
  MessageReaderViewModel,
} from "@/components/mail/use-message-reader-controller";
import { ReaderActionButton, ReaderActionIcon } from "./message-reader-action-button";
import { MessageReaderMoreActionsPopover } from "./message-reader-more-actions-popover";
import { MessageReaderMoveMenu } from "./message-reader-move-menu";

export function ReaderStarButton({ controller }: { controller: MessageReaderController }) {
  const { isBusy, isFlagged, props } = controller;
  if (!props.onToggleFlagged) return null;
  return (
    <ReaderActionIcon
      disabled={isBusy}
      icon={<Star aria-hidden className={cn("size-5", isFlagged ? "fill-current text-accent" : "text-[var(--icon-secondary)]")} />}
      onClick={props.onToggleFlagged}
      tooltip={isFlagged ? "Unstar" : "Star"}
    />
  );
}

/** Close and previous/next on the left; what people do with a message on the right, and everything else under More. */
export function MessageReaderDesktopToolbar({
  controller,
  view,
}: {
  controller: MessageReaderController;
  view: MessageReaderViewModel;
}) {
  const { hasPrev, hasNext, isBusy, canReply, props } = controller;
  const { onClose, onNavigatePrev, onNavigateNext, onArchive, onReply, onDelete, onMarkAsUnread, onMove } = props;
  const { isInTrash, isInSpam, otherMailboxes } = view;

  return (
    <WarmTooltipGroup lean={8}>
      <div className="flex h-[70px] shrink-0 items-center gap-1 px-5">
        {onClose ? (
          <ReaderActionIcon icon={Icon.Close} onClick={onClose} tooltip="Close message" />
        ) : null}
        <ReaderActionIcon disabled={!hasPrev} icon={Icon.ChevronUp} onClick={onNavigatePrev} tooltip="Previous message" />
        <ReaderActionIcon disabled={!hasNext} icon={Icon.ChevronDown} onClick={onNavigateNext} tooltip="Next message" />

        <div className="ml-auto flex items-center gap-1">
          <ReaderStarButton controller={controller} />
          <ReaderActionIcon
            disabled={isBusy}
            icon={Icon.EnvelopeUnread}
            onClick={onMarkAsUnread}
            tooltip="Mark as unread"
          />
          {onArchive && !isInSpam && !isInTrash ? (
            <ReaderActionIcon disabled={isBusy} icon={Icon.Archive} onClick={onArchive} tooltip="Archive" />
          ) : null}
          <MessageReaderMoveMenu mailboxes={otherMailboxes} disabled={isBusy} onMove={onMove} />
          <ReaderActionIcon
            disabled={isBusy}
            icon={Icon.Trash}
            onClick={onDelete}
            tooltip={isInTrash ? "Delete permanently" : "Move to trash"}
          />
          <ReaderActionButton className="mx-1.5" disabled={!canReply} icon={Icon.Reply} onClick={onReply}>
            Reply
          </ReaderActionButton>
          <MessageReaderMoreActionsPopover controller={controller} view={view} />
        </div>
      </div>
    </WarmTooltipGroup>
  );
}
