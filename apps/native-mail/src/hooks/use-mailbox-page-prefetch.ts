import { useEffect, useEffectEvent, useRef } from "react";
import type { ListViewToken } from "react-native";
import { mailErrorMessage, onServiceRecovered } from "@workspace/calendar-core";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { shouldPrefetchNextMailboxPage } from "@/lib/mail/mail-pagination";
import type { useMailboxMessages } from "@/lib/mail/use-mail";

type NextPageQuery = Pick<
  ReturnType<typeof useMailboxMessages>,
  "hasNextPage" | "isFetching" | "isFetchingNextPage" | "isFetchNextPageError" | "fetchNextPage" | "refetch"
>;

/** Loads the next mailbox page while a page of rows is still below the viewport. */
export function useMailboxPagePrefetch(query: NextPageQuery, rowCount: number) {
  const { hasNextPage, isFetching, isFetchingNextPage, isFetchNextPageError, fetchNextPage, refetch } = query;
  const { toast } = useToast();
  const requestedRef = useRef(false);
  const failedRef = useRef(false);
  const loadAheadRef = useRef<(lastVisibleIndex: number) => Promise<void>>(async () => {});

  useEffect(() => {
    failedRef.current = isFetchNextPageError;
  }, [isFetchNextPageError]);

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
      const readOn = async () => {
        // A next page cancels a refresh under way and starts by its old rows, so mail that moved up since would be skipped.
        if (isFetching) await refetch({ cancelRefetch: false });
        const { isFetchNextPageError: failed, error } = await fetchNextPage({ cancelRefetch: false });
        if (failed) toast(mailErrorMessage(error, "Could not load more messages. Pull down to try again."), "error");
      };
      await readOn().finally(() => {
        requestedRef.current = false;
      });
    };
  }, [fetchNextPage, hasNextPage, isFetching, isFetchingNextPage, refetch, rowCount, toast]);

  const retryFailedPage = useEffectEvent(async () => {
    if (isFetchNextPageError) await loadAheadRef.current(Number.MAX_SAFE_INTEGER);
  });
  useEffect(() => onServiceRecovered("mail", () => retryFailedPage()), []);

  // The loading row that goes away after a failure counts as a new end, so only a scroll or mail answering again retries.
  const onEndReached = () => {
    if (!failedRef.current) loadAheadRef.current(Number.MAX_SAFE_INTEGER).catch(() => undefined);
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
