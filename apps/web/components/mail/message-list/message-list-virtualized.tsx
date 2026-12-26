"use client";

import { useEffect, useEffectEvent, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { MAIL_FILE_SEARCH_OLDER, mailFileSearchText } from "@workspace/calendar-client/use-mail-files";
import { AppLoadingState, Button } from "@workspace/ui/components/ui";
import { useIsMobile } from "@workspace/ui/hooks";
import { cn } from "@workspace/ui/lib/utils";
import { MessageListDayHeader, MessageListRow } from "./message-list-row";
import type {
  MessageListPaginationState,
  MessageListRowInteraction,
  MessageListRowPresentation,
} from "./message-list-types";
import {
  DAY_HEADER_HEIGHT,
  MOBILE_ROW_HEIGHT,
  ROW_GAP,
  ROW_HEIGHT,
  SCROLL_LOAD_THRESHOLD,
  type MessageListItem,
} from "./message-list-utils";

export type MessageListVirtualizedProps = {
  items: MessageListItem[];
  primaryIds: Set<string>;
  interaction: MessageListRowInteraction;
  presentation: MessageListRowPresentation;
  pagination: MessageListPaginationState;
  /** While selecting, day headings offer select-all and the list scrolls clear of the floating action bar. */
  selectionActive: boolean;
};

function itemHeight(item: MessageListItem | undefined, rowHeight: number) {
  return item?.kind === "row" ? rowHeight : DAY_HEADER_HEIGHT;
}

function findThreadRowIndex(
  items: MessageListItem[],
  messageId: string | null | undefined,
) {
  if (!messageId) return -1;
  return items.findIndex(
    (item) =>
      item.kind === "row" &&
      (item.row.latestMessage.id === messageId || item.row.messageIds.includes(messageId)),
  );
}

export function MessageListVirtualized({
  items,
  primaryIds,
  interaction,
  presentation,
  pagination,
  selectionActive,
}: MessageListVirtualizedProps) {
  "use no memo";
  const { selectedMessageId, selectedIds, onToggleSelect } = interaction;
  const { hasMore, isLoadingMore, loadMoreFailed, onLoadMore, fileSearch } = pagination;
  const scrollRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  const rowHeight = isMobile ? MOBILE_ROW_HEIGHT : ROW_HEIGHT;
  const estimateRowSize = (index: number) => itemHeight(items[index], rowHeight);

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: estimateRowSize,
    overscan: 8,
    gap: isMobile ? 0 : ROW_GAP,
    getItemKey: (index) => items[index]?.id ?? String(index),
  });

  const virtualItems = virtualizer.getVirtualItems();
  const lastIndex = virtualItems[virtualItems.length - 1]?.index;
  const nearEnd = lastIndex !== undefined && lastIndex >= items.length - 5;
  const canLoadMore = hasMore && !isLoadingMore && !fileSearch?.isReading && !fileSearch?.isPaused && Boolean(onLoadMore);
  const loadMore = useEffectEvent(() => onLoadMore?.());

  // A filter can leave a page too short to scroll, even when more mail is available.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element || !canLoadMore) return;

    let timer: ReturnType<typeof setTimeout>;
    const checkScroll = () => {
      const remaining = element.scrollHeight - element.scrollTop - element.clientHeight;
      if (!nearEnd && remaining > SCROLL_LOAD_THRESHOLD * 5) return;
      clearTimeout(timer);
      timer = setTimeout(() => loadMore(), 150);
    };

    element.addEventListener("scroll", checkScroll, { passive: true });
    const resizeObserver = new ResizeObserver(checkScroll);
    if (!loadMoreFailed) {
      checkScroll();
      resizeObserver.observe(element);
    }
    return () => {
      element.removeEventListener("scroll", checkScroll);
      resizeObserver.disconnect();
      clearTimeout(timer);
    };
  }, [canLoadMore, loadMoreFailed, nearEnd, items.length]);

  useEffect(() => {
    const index = findThreadRowIndex(items, selectedMessageId);
    if (index >= 0) {
      virtualizer.scrollToIndex(index, { align: "auto" });
    }
  }, [selectedMessageId, items, virtualizer]);

  return (
    <div
      ref={scrollRef}
      data-mail-list-scroll
      className={cn(
        "flex min-h-0 flex-1 flex-col overflow-y-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden",
        selectionActive ? "pb-20" : "pb-3",
      )}
    >
      <div
        className="relative w-full"
        style={{ height: `${virtualizer.getTotalSize()}px` }}
      >
        {virtualItems.map((virtualRow) => {
          const item = items[virtualRow.index];
          if (!item) return null;

          // Measured, so an expanded thread's child rows push the next row down instead of overlapping it.
          return (
            <div
              key={virtualRow.key}
              ref={virtualizer.measureElement}
              data-index={virtualRow.index}
              className="absolute top-0 left-0 w-full"
              style={{ transform: `translateY(${virtualRow.start}px)` }}
            >
              {item.kind === "day" ? (
                <MessageListDayHeader
                  label={item.label}
                  selectionActive={selectionActive}
                  allSelected={item.messageIds.every((id) => selectedIds.has(id))}
                  onToggleDay={(event) => onToggleSelect(event, item.messageIds)}
                />
              ) : (
                <MessageListRow
                  row={item.row}
                  primaryIds={primaryIds}
                  interaction={interaction}
                  presentation={presentation}
                  height={rowHeight}
                />
              )}
            </div>
          );
        })}
      </div>
      {((hasMore && isLoadingMore) || fileSearch?.isReading) && (
        <div className="flex items-center justify-center py-4">
          <AppLoadingState variant="inline" text={fileSearch?.isReading ? "Looking for attachments…" : "Loading more messages…"} />
        </div>
      )}
      {hasMore && !isLoadingMore && fileSearch?.isPaused && (
        <div className="flex flex-col items-center gap-3 p-4 text-center">
          <p className="text-sm text-muted-foreground">{mailFileSearchText(fileSearch.listed)}</p>
          <Button variant="outline" size="sm" className="pointer-coarse:h-11" onClick={fileSearch.searchOlder}>
            {MAIL_FILE_SEARCH_OLDER}
          </Button>
        </div>
      )}
    </div>
  );
}
