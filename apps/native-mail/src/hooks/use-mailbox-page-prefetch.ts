import { useEffect, useRef } from "react";
import type { ListViewToken } from "react-native";
import { isOnConnectionCard, mailErrorMessage, onServiceRecovered } from "@workspace/calendar-core";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { shouldPrefetchNextMailboxPage } from "@/lib/mail/mail-pagination";
import type { useMailboxMessages } from "@/lib/mail/use-mail";

type NextPageQuery = Pick<
  ReturnType<typeof useMailboxMessages>,
  "dataUpdatedAt" | "error" | "failureReason" | "hasNextPage" | "isError" | "isFetchNextPageError" | "isFetching" | "isFetchingNextPage" | "fetchNextPage" | "refetch"
>;

const startPaging = (listId: string | null) => ({
  listId,
  isRequested: false,
  /** A page was wanted and not read, which a refresh and FlatList both forget. */
  isOwed: false,
  /** The page waits for a refresh that a star interrupted, whose failure is then the page's own. */
  isInterrupted: false,
  /** The user was told that the page failed. */
  isTold: false,
  isRefreshing: false,
});

function tellOnce(paging: ReturnType<typeof startPaging>, toast: ReturnType<typeof useToast>["toast"], error: unknown): void {
  if (paging.isTold || isOnConnectionCard("mail")) return;
  paging.isTold = true;
  toast(mailErrorMessage(error, "Could not load more messages. Pull down to try again."), "error");
}

/** Loads the next mailbox page while a page of rows is still below the viewport. */
export function useMailboxPagePrefetch(query: NextPageQuery, rowCount: number, listId: string | null, isPaused = false) {
  const { dataUpdatedAt, error, failureReason, hasNextPage, isError, isFetchNextPageError, isFetching, isFetchingNextPage, fetchNextPage, refetch } = query;
  const isRefreshing = isFetching && !isFetchingNextPage;
  // Starring a mail clears the error of a failed refresh, but not the reason why the last request failed.
  const hasFailedRefresh = failureReason !== null && !isFetchNextPageError;
  const { toast } = useToast();
  /** Starts again for each list, so a late answer or an owed page of a list that was left never reaches the next one. */
  const pagingRef = useRef(startPaging(listId));
  const loadAheadRef = useRef<(lastVisibleIndex: number) => Promise<void>>(async () => {});

  useEffect(() => {
    if (pagingRef.current.listId !== listId) pagingRef.current = startPaging(listId);
    const paging = pagingRef.current;
    loadAheadRef.current = async (lastVisibleIndex) => {
      // Query state lags one render behind a request, so guard against a second call cancelling the first.
      if (paging.isRequested) return;
      if (
        !shouldPrefetchNextMailboxPage({
          lastVisibleIndex,
          rowCount,
          hasNextPage,
          isFetchingNextPage,
        })
      ) {
        return;
      }
      if (isPaused) {
        paging.isOwed = true;
        return;
      }
      paging.isRequested = true;
      const readPage = async () => {
        if (!isFetching && !hasFailedRefresh) return fetchNextPage({ cancelRefetch: false });
        // Read behind rows that are not refreshed yet, the next page would skip mail that moved up since.
        const refreshed = await refetch({ cancelRefetch: false });
        if (refreshed.isError || paging !== pagingRef.current) return refreshed;
        // Starring a mail cancels a refresh, which then ends without an error and starts again after the star.
        return refreshed.dataUpdatedAt === dataUpdatedAt ? null : fetchNextPage({ cancelRefetch: false });
      };
      const readOn = async () => {
        const read = await readPage();
        if (paging !== pagingRef.current) return;
        if (!read) {
          // The interrupted refresh is not one that ended, so the page waits for the one that starts again.
          paging.isRefreshing = false;
          paging.isInterrupted = true;
          paging.isOwed = true;
          return;
        }
        paging.isOwed = read.isError;
        if (read.isError) tellOnce(paging, toast, read.error);
        else paging.isTold = false;
      };
      await readOn().finally(() => {
        paging.isRequested = false;
      });
    };
  }, [dataUpdatedAt, fetchNextPage, hasFailedRefresh, hasNextPage, isFetching, isFetchingNextPage, isPaused, listId, refetch, rowCount, toast]);

  const readOwedPage = async () => {
    if (pagingRef.current.isOwed) await loadAheadRef.current(Number.MAX_SAFE_INTEGER);
  };
  useEffect(() => onServiceRecovered("mail", readOwedPage), []);
  useEffect(() => {
    if (!isPaused) readOwedPage().catch(() => undefined);
  }, [isPaused]);
  useEffect(() => {
    const paging = pagingRef.current;
    const hasEnded = paging.isRefreshing && !isRefreshing;
    paging.isRefreshing = isRefreshing;
    if (!hasEnded) return;
    if (!isError) readOwedPage().catch(() => undefined);
    else if (paging.isInterrupted && paging.isOwed) tellOnce(paging, toast, error);
    paging.isInterrupted = false;
  }, [error, isError, isRefreshing, listId, toast]);

  // The loading row that goes away after a failure counts as a new end, so the page then waits for a scroll, a refresh or mail answering again.
  const onEndReached = () => {
    if (isError) pagingRef.current.isOwed = true;
    else loadAheadRef.current(Number.MAX_SAFE_INTEGER).catch(() => undefined);
  };

  // FlatList rejects a changing onViewableItemsChanged, so this stays stable and reads the latest state via ref.
  const onViewableItemsChanged = ({
    viewableItems,
  }: {
    viewableItems: ListViewToken[];
  }) => {
    let lastVisibleIndex = -1;
    for (const token of viewableItems) {
      if (token.index != null && token.index > lastVisibleIndex) {
        lastVisibleIndex = token.index;
      }
    }
    if (lastVisibleIndex >= 0) loadAheadRef.current(lastVisibleIndex).catch(() => undefined);
  };

  return { onEndReached, onViewableItemsChanged };
}
