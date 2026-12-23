import { useCallback, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { occurrenceOfSeries } from "@workspace/calendar-core";
import { calendarApiService } from "@workspace/native-core/lib/api";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import type { EventSheetMode } from "@/components/event/EventSheet";
import {
  calendarsQueryOptions,
  userSettingsQueryOptions,
} from "@/lib/calendar-query-options";
import { findCachedEvent } from "@/lib/optimistic-events";
import { currentEventId, eventWritesSettled } from "@/lib/pending-event-writes";

/** The opened event, followed to the id an earlier change gives it; the listed copy shows until its details load, or when they cannot. */
export function useEventSheetEvent(mode: EventSheetMode | null, visible: boolean) {
  const eventId = mode && mode.type !== "create" ? mode.eventId : undefined;
  const queryClient = useQueryClient();
  // What the sheet shows stays that event until it is opened again, even once the tapped id names another day.
  const [opened, setOpened] = useState({ mode, id: eventId ?? "" });
  const followedId = opened.mode === mode ? opened.id : (eventId ?? "");
  const subscribe = useCallback(
    (onChange: () => void) =>
      // A query is added while a component renders, when no other may be told to update.
      queryClient.getQueryCache().subscribe(({ type }) => {
        if (type !== "added") onChange();
      }),
    [queryClient],
  );
  const currentId = useSyncExternalStore(subscribe, () =>
    currentEventId(queryClient, followedId),
  );
  if (opened.mode !== mode || opened.id !== currentId) setOpened({ mode, id: currentId });
  const cachedEvent = eventId
    ? findCachedEvent(queryClient, currentId)
    : undefined;
  const { data, isLoading, refetch } = useQuery({
    queryKey: QUERY_KEYS.eventDetail(currentId),
    queryFn: async () => {
      // Until an unsaved change is stored, the server still answers with the event from before it.
      await eventWritesSettled(currentId);
      return calendarApiService.getEvent(currentId);
    },
    enabled: !!eventId && visible,
    placeholderData: cachedEvent,
    // An occurrence id loads its series row; keep the tapped occurrence so its date shows and recurring edits target it.
    select: (event) =>
      event.id === currentId
        ? event
        : (cachedEvent ?? occurrenceOfSeries(event, currentId)),
  });
  return { eventId, event: data ?? cachedEvent, isLoading, refetch };
}

export function useEventSheetCalendars(visible: boolean) {
  return useQuery({ ...calendarsQueryOptions, enabled: visible });
}

export function useEventSheetSettings(visible: boolean) {
  return useQuery({ ...userSettingsQueryOptions, enabled: visible });
}
