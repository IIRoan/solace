import { queryOptions, replaceEqualDeep } from "@tanstack/react-query";
import type { EventsResponse } from "@workspace/calendar-core";
import { calendarApiService } from "@workspace/native-core/lib/api";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";

export const userSettingsQueryOptions = queryOptions({
  queryKey: QUERY_KEYS.settings(),
  queryFn: () => calendarApiService.getUserSettings(),
  refetchOnWindowFocus: true,
});

export const calendarsQueryOptions = queryOptions({
  queryKey: QUERY_KEYS.calendars(),
  queryFn: () => calendarApiService.getCalendars(),
  refetchOnWindowFocus: true,
});

function keepInstant(previous: Date, next: Date): Date {
  return previous instanceof Date &&
    next instanceof Date &&
    previous.getTime() === next.getTime()
    ? previous
    : next;
}

/** TanStack's sharing never equates two Dates, so each event first takes its predecessor's equal timestamps. */
function shareUnchangedEvents(
  previous: EventsResponse | undefined,
  next: EventsResponse,
): EventsResponse {
  if (!previous) return next;
  return replaceEqualDeep(previous, {
    ...next,
    events: next.events.map((event, index) => {
      const prior = previous.events[index];
      return prior && prior.id === event.id
        ? {
            ...event,
            start: keepInstant(prior.start, event.start),
            end: keepInstant(prior.end, event.end),
            createdAt: keepInstant(prior.createdAt, event.createdAt),
            updatedAt: keepInstant(prior.updatedAt, event.updatedAt),
          }
        : event;
    }),
  });
}

/** Every reader and prefetch of a range shares these, because the last one to touch a key sets its sharing. */
export function eventsRangeQueryOptions(start: Date, end: Date) {
  return queryOptions({
    queryKey: QUERY_KEYS.events(start.toISOString(), end.toISOString()),
    queryFn: () => calendarApiService.getEvents(start, end),
    structuralSharing: (previous, next) =>
      // An events range key only ever holds an EventsResponse.
      shareUnchangedEvents(
        previous as EventsResponse | undefined,
        next as EventsResponse,
      ),
  });
}
