"use client";

import { Icon } from "@workspace/ui/solace";
import type { MessageReaderController } from "@/components/mail/use-message-reader-controller";
import { ReaderActionIcon } from "./message-reader-action-button";
import { ReaderStarButton } from "./message-reader-desktop-toolbar";

/** The sheet's handle row: closing on the left, moving through the list and the rest of the actions on the right. */
export function MessageReaderMobileToolbar({ controller }: { controller: MessageReaderController }) {
  const { dispatchChrome, hasPrev, hasNext, isBusy, props } = controller;
  const { onClose, onNavigatePrev, onNavigateNext } = props;

  return (
    <div data-sheet-handle className="shrink-0 touch-none">
      <div aria-hidden className="mx-auto mt-[9px] h-[5px] w-[38px] rounded-full bg-foreground/25" />
      <div className="flex items-center pt-0.5 pr-2.5 pl-2">
        {onClose ? (
          <ReaderActionIcon icon={Icon.ChevronDown} aria-label="Close message" onClick={onClose} />
        ) : null}
        <div className="ml-auto flex items-center">
          <ReaderActionIcon
            disabled={!hasPrev}
            icon={Icon.ChevronLeft}
            aria-label="Previous message"
            onClick={onNavigatePrev}
          />
          <ReaderActionIcon
            disabled={!hasNext}
            icon={Icon.ChevronRight}
            aria-label="Next message"
            onClick={onNavigateNext}
          />
          <ReaderStarButton controller={controller} />
          <ReaderActionIcon
            icon={Icon.OverflowH}
            aria-label="More actions"
            disabled={isBusy}
            onClick={() => dispatchChrome({ type: "patch", patch: { moreActionsOpen: true } })}
          />
        </div>
      </div>
    </div>
  );
}
