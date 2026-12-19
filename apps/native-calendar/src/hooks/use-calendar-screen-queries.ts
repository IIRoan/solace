import { useSyncExternalStore } from "react";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { getErrorMessage, type EventsResponse } from "@workspace/calendar-core";
import { calendarApiService } from "@workspace/native-core/lib/api";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import type { KitEventMove } from "../components/calendar/calendar-kit-adapter";
import {
  eventsRangeQueryOptions,
  userSettingsQueryOptions,
} from "../lib/calendar-query-options";
import {
  findCachedEvent,
  invalidateWrittenEvent,
  optimisticallyPatchEvent,
  rollbackFromSnapshot,
} from "../lib/optimistic-events";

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
    enabled: input.enabled,
    initialData: input.seed?.data,
    initialDataUpdatedAt: input.seed?.updatedAt,
    placeholderData: keepPreviousData,
  });
}

export function useMoveCalendarEvent(timezone: string) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: ({ eventId, start, end, recurrenceEdit }: KitEventMove) => {
      if (recurrenceEdit) {
        return calendarApiService.editRecurringEvent(
          recurrenceEdit.parentEventId,
          {
            editScope: "this_only",
            occurrenceDate: recurrenceEdit.occurrenceDate,
            updates: { start, end },
          },
        );
      }

      return calendarApiService.updateEvent(eventId, {
        start,
        end,
        timezone,
      });
    },
    onMutate: async ({ eventId, start, end }) => {
      const moved = findCachedEvent(queryClient, eventId);
      const snapshot = await optimisticallyPatchEvent(queryClient, eventId, {
        start: new Date(start),
        end: new Date(end),
      });
      return { snapshot, moved };
    },
    onError: (err: unknown, _vars, context) => {
      if (context?.snapshot) {
        rollbackFromSnapshot(queryClient, context.snapshot);
      }
      toast(getErrorMessage(err, "Failed to move event"), "error");
    },
    onSuccess: (saved, { recurrenceEdit }, { moved }) => {
      invalidateWrittenEvent(queryClient, [recurrenceEdit ? undefined : moved, saved]);
    },
  });
}
