import { useEffect, useRef } from "react";
import type { ListViewToken } from "react-native";
import { getReachability, mailErrorMessage, onServiceRecovered } from "@workspace/calendar-core";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { shouldPrefetchNextMailboxPage } from "@/lib/mail/mail-pagination";
import type { useMailboxMessages } from "@/lib/mail/use-mail";

type NextPageQuery = Pick<
  ReturnType<typeof useMailboxMessages>,
  "hasNextPage" | "isError" | "isFetching" | "isFetchingNextPage" | "isRefetchError" | "fetchNextPage" | "refetch"
>;

/** Loads the next mailbox page while a page of rows is still below the viewport. */
export function useMailboxPagePrefetch(query: NextPageQuery, rowCount: number, listId: string | null) {
  const { hasNextPage, isError, isFetching, isFetchingNextPage, isRefetchError, fetchNextPage, refetch } = query;
  const isRefreshing = isFetching && !isFetchingNextPage;
  const { toast } = useToast();
  const requestedRef = useRef(false);
  /** A page was wanted and not read, which a refresh and FlatList both forget. */
  const owedRef = useRef(false);
  const wasRefreshingRef = useRef(false);
  /** The list whose next page was said to have failed. */
  const toldListRef = useRef<string | null>(null);
  const loadAheadRef = useRef<(lastVisibleIndex: number) => Promise<void>>(async () => {});

  useEffect(() => {
    loadAheadRef.current = async (lastVisibleIndex) => {
      // Query state lags one render behind a request, so guard against a second call cancelling the first.
      if (requestedRef.current) return;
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
      requestedRef.current = true;
      const readPage = async () => {
        if (!isFetching && !isRefetchError) return fetchNextPage({ cancelRefetch: false });
        // Read behind rows that are not refreshed yet, the next page would skip mail that moved up since.
        const refreshed = await refetch({ cancelRefetch: false });
        return refreshed.isError ? refreshed : fetchNextPage({ cancelRefetch: false });
      };
      const readOn = async () => {
        const { isError: failed, error } = await readPage();
        owedRef.current = failed;
        if (!failed) toldListRef.current = null;
        // While mail cannot be reached, the connection card says so already.
        else if (toldListRef.current !== listId && !getReachability().unreachable.includes("mail")) {
          toldListRef.current = listId;
          toast(mailErrorMessage(error, "Could not load more messages. Pull down to try again."), "error");
        }
      };
      await readOn().finally(() => {
        requestedRef.current = false;
      });
    };
  }, [fetchNextPage, hasNextPage, isFetching, isFetchingNextPage, isRefetchError, listId, refetch, rowCount, toast]);

  const readOwedPage = async () => {
    if (owedRef.current) await loadAheadRef.current(Number.MAX_SAFE_INTEGER);
  };
  useEffect(() => onServiceRecovered("mail", readOwedPage), []);
  useEffect(() => {
    const hasRefreshed = wasRefreshingRef.current && !isRefreshing && !isError;
    wasRefreshingRef.current = isRefreshing;
    if (hasRefreshed) readOwedPage().catch(() => undefined);
  }, [isError, isRefreshing]);

  // The loading row that goes away after a failure counts as a new end, so the page then waits for a scroll, a refresh or mail answering again.
  const onEndReached = () => {
    if (isError) owedRef.current = true;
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
