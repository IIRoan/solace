import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import {
  hashKey,
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  onServiceRecovered,
  type EventsResponse,
} from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import {
  eventsRangeQueryOptions,
  userSettingsQueryOptions,
} from "@/lib/calendar-query-options";
import { readCachedEventsForRange } from "@/lib/optimistic-events";
import { eventWritesSettled, hasPendingEventWrites } from "@/lib/pending-event-writes";

const SETTINGS_HASH = hashKey(userSettingsQueryOptions.queryKey);

export function useCalendarScreenSettings() {
  return useQuery(userSettingsQueryOptions);
}

/** The root stays mounted through sign-out, so it must neither fetch settings nor retain the cleared query. */
export function useCachedDefaultView() {
  const client = useQueryClient();
  const subscribe = useCallback(
    (onChange: () => void) =>
      // A query is added while a component renders, when no other may be told to update.
      client.getQueryCache().subscribe(({ type, query }) => {
        if (type !== "added" && query.queryHash === SETTINGS_HASH) onChange();
      }),
    [client],
  );
  return useSyncExternalStore(
    subscribe,
    () => client.getQueryData(userSettingsQueryOptions.queryKey)?.defaultView,
  );
}

/** Range query seeded from the prefetched months so optimistic writes land in real cache data. */
export function useCalendarScreenEvents(input: {
  start: Date;
  end: Date;
  /** The dates on screen, without the pages loaded beside them. */
  page: { start: Date; end: Date };
  enabled: boolean;
  seed: { data: EventsResponse; updatedAt: number } | undefined;
}) {
  const client = useQueryClient();
  const query = useQuery({
    ...eventsRangeQueryOptions(input.start, input.end),
    // Returning to the app shows what changed elsewhere; an unsaved change reads the range again itself once it settles.
    refetchOnWindowFocus: () => !hasPendingEventWrites(),
    enabled: input.enabled,
    initialData: input.seed?.data,
    initialDataUpdatedAt: input.seed?.updatedAt,
    placeholderData: keepPreviousData,
  });
  const { isLoadingError } = query;
  const { start, end } = input.page;
  // Offline the range fails as soon as one page beside it was never loaded, while the page on screen may well be.
  const loaded = useMemo(
    () => (isLoadingError ? readCachedEventsForRange(client, start, end)?.data : undefined),
    [client, isLoadingError, start, end],
  );
  return {
    data: query.data ?? loaded,
    isLoading: query.isLoading,
    isPlaceholderData: query.isPlaceholderData,
    isLoadingError: isLoadingError && !loaded,
    refetch: query.refetch,
  };
}

/** Pull to refresh; read before an unsaved change is stored, the event would jump back. */
export async function refetchAfterWrites(
  queries: readonly { refetch: () => Promise<unknown> }[],
): Promise<void> {
  await eventWritesSettled();
  await Promise.all(queries.map((query) => query.refetch()));
}

/** Reads what is on screen again as soon as the API answers after an outage, whatever its age. */
export function useRefreshAfterOutage(): void {
  const client = useQueryClient();
  useEffect(() => {
    const refresh = async () => {
      await eventWritesSettled();
      const keys = [QUERY_KEYS.eventsRoot(), QUERY_KEYS.calendars(), QUERY_KEYS.settings()];
      await Promise.all(
        keys.map((queryKey) =>
          client.refetchQueries({ queryKey, type: "active" }, { cancelRefetch: false }),
        ),
      );
    };
    return onServiceRecovered("api", refresh);
  }, [client]);
}
