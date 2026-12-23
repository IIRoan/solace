import { useEffect, useSyncExternalStore } from "react";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  getReachability,
  subscribeReachability,
  type EventsResponse,
} from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import {
  eventsRangeQueryOptions,
  userSettingsQueryOptions,
} from "@/lib/calendar-query-options";
import { eventWritesSettled, hasPendingEventWrites } from "@/lib/pending-event-writes";

export function useCalendarScreenSettings() {
  return useQuery(userSettingsQueryOptions);
}

/** The root stays mounted through sign-out, so it must neither fetch settings nor retain the cleared query. */
export function useCachedDefaultView() {
  const client = useQueryClient();
  return useSyncExternalStore(
    client.getQueryCache().subscribe,
    () => client.getQueryData(userSettingsQueryOptions.queryKey)?.defaultView,
  );
}

/** Range query seeded from the prefetched months so optimistic writes land in real cache data. */
export function useCalendarScreenEvents(input: {
  start: Date;
  end: Date;
  enabled: boolean;
  seed: { data: EventsResponse; updatedAt: number } | undefined;
}) {
  return useQuery({
    ...eventsRangeQueryOptions(input.start, input.end),
    // Returning to the app shows what changed elsewhere; an unsaved change reads the range again itself once it settles.
    refetchOnWindowFocus: () => !hasPendingEventWrites(),
    enabled: input.enabled,
    initialData: input.seed?.data,
    initialDataUpdatedAt: input.seed?.updatedAt,
    placeholderData: keepPreviousData,
  });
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
    const isDown = () => getReachability().unreachable.includes("api");
    const refresh = async () => {
      await eventWritesSettled();
      const keys = [QUERY_KEYS.eventsRoot(), QUERY_KEYS.calendars(), QUERY_KEYS.settings()];
      await Promise.all(
        keys.map((queryKey) =>
          client.refetchQueries({ queryKey, type: "active" }, { cancelRefetch: false }),
        ),
      );
    };
    let wasDown = isDown();
    return subscribeReachability(() => {
      const recovered = wasDown && !isDown();
      wasDown = isDown();
      // repo-rules-allow async-promise-handling: refetchQueries settles without throwing unless asked to.
      if (recovered) void refresh();
    });
  }, [client]);
}
