import {
  useQuery,
  useMutation,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { webQueryKeys } from "@/lib/query-keys";
import { calendarsQueryOptions } from "@/lib/calendar-query-options";
import { calendarApiService } from "@/lib/calendar-api-service";
import { useApiRecovered } from "@/hooks/use-api-recovered";
import {
  type CalendarEvent,
  type Calendar,
  type CalendarView,
  type EventCategory,
  type CreateEventRequest,
  type UpdateEventRequest,
  type CreateCalendarRequest,
  type UpdateCalendarRequest,
  type ApiError,
  CALENDARS_QUERY_KEY,
  EVENTS_QUERY_KEY,
  CATEGORIES_QUERY_KEY,
  invitationByExternalIdQueryKey,
  isRecurringSeriesMember,
  resolveRecurringEventTarget,
  resolveTimezone,
  type DeleteCalendarAction,
  type RecurrenceDeleteScope,
  type RecurrenceEditScope,
} from "@workspace/calendar-core";
import { invalidateEventTrash } from "@workspace/calendar-client/event-trash-query-options";
import { invalidateEventRangesTouching } from "@workspace/calendar-client/use-event-trash";
import {
  persistRecurringEventDelete as deleteRecurringWith,
  persistRecurringEventEdit as editRecurringWith,
  type DeleteRecurringEventInput,
  type EditRecurringEventInput,
} from "@workspace/calendar-client";
import {
  eventsQueryRange,
  useCalendarEventsLoader,
  type DateRange,
} from "./use-calendar-events-loader";

const DEFAULT_CACHE_TIMEOUT_MS = 5 * 60 * 1000;

export type { DeleteRecurringEventInput, EditRecurringEventInput };

type EventCacheSnapshot = Array<[QueryKey, CalendarEvent[] | undefined]>;

function hasRecurrence(
  event: { recurrence?: string | null } | null | undefined,
): boolean {
  return Boolean(event?.recurrence);
}

/** The copy in the range read last; a month out of view can still list the event as it was before its series changed. */
export function findEventInCache(
  queryClient: QueryClient,
  id: string,
): CalendarEvent | null {
  let newest: { event: CalendarEvent; readAt: number } | null = null;
  for (const { state } of queryClient.getQueryCache().findAll({ queryKey: EVENTS_QUERY_KEY })) {
    const events = state.data as CalendarEvent[] | undefined;
    const event = Array.isArray(events) ? events.find((candidate) => candidate.id === id) : undefined;
    if (event && (!newest || state.dataUpdatedAt > newest.readAt)) {
      newest = { event, readAt: state.dataUpdatedAt };
    }
  }
  return newest?.event ?? null;
}

/** Shows a change in a cached range, which still counts as read when the server last answered; an outdated one stays the oldest. */
function showInRange(queryClient: QueryClient, key: QueryKey, events: CalendarEvent[] | undefined) {
  const state = queryClient.getQueryState(key);
  queryClient.setQueryData(key, events, {
    updatedAt: state?.isInvalidated ? 0 : state?.dataUpdatedAt,
  });
}

async function snapshotEventCache(
  queryClient: QueryClient,
): Promise<EventCacheSnapshot> {
  await queryClient.cancelQueries({ queryKey: EVENTS_QUERY_KEY });
  return queryClient.getQueriesData<CalendarEvent[]>({
    queryKey: EVENTS_QUERY_KEY,
  });
}

export function restoreEventCache(
  queryClient: QueryClient,
  snapshot: EventCacheSnapshot | undefined,
) {
  for (const [key, data] of snapshot ?? []) {
    showInRange(queryClient, key, data);
  }
}

/** Puts the lists back and reads them again, because another change may have landed since they were copied. */
function undoEventChange(queryClient: QueryClient, snapshot: EventCacheSnapshot | undefined) {
  if (!snapshot) return;
  restoreEventCache(queryClient, snapshot);
  queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
}

/** Restarts the reads a change cancelled, or a month it did not touch would never finish loading. */
function resumeEventReads(queryClient: QueryClient) {
  queryClient.refetchQueries({ queryKey: EVENTS_QUERY_KEY, type: "active", stale: true, fetchStatus: "idle" });
}

function mapCachedEvents(
  queryClient: QueryClient,
  map: (events: CalendarEvent[]) => CalendarEvent[],
) {
  for (const [key, events] of queryClient.getQueriesData<CalendarEvent[]>({ queryKey: EVENTS_QUERY_KEY })) {
    if (Array.isArray(events)) showInRange(queryClient, key, map(events));
  }
}

/** A split gives later occurrences another series, so search must not open the ones it loaded before. */
function invalidateSeries(queryClient: QueryClient) {
  queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
  queryClient.invalidateQueries({ queryKey: webQueryKeys.unifiedSearchCalendarCorpus() });
}

function toContentPatch(updates: UpdateEventRequest): Partial<CalendarEvent> {
  const patch: Partial<CalendarEvent> = {};
  if (updates.title !== undefined) patch.title = updates.title;
  if (updates.description !== undefined) {
    patch.description = updates.description;
  }
  if (updates.location !== undefined) patch.location = updates.location;
  if (updates.calendarId !== undefined) patch.calendarId = updates.calendarId;
  if (updates.categoryId !== undefined) {
    patch.categoryId = updates.categoryId || null;
  }
  return patch;
}

function toOccurrencePatch(
  updates: UpdateEventRequest,
): Partial<CalendarEvent> {
  const patch = toContentPatch(updates);
  if (updates.start) patch.start = new Date(updates.start);
  if (updates.end) patch.end = new Date(updates.end);
  if (updates.allDay !== undefined) patch.allDay = updates.allDay;
  return patch;
}

/** Moves the cached event to its new times before the server answers, so a drag or resize lands at once. */
export async function patchCachedEventTiming(
  queryClient: QueryClient,
  id: string,
  { start, end, allDay }: UpdateEventRequest,
) {
  const previous = findEventInCache(queryClient, id);
  // A content-only edit leaves the cache alone, so no range fetch is cancelled for it.
  if (!start && !end && allDay === undefined) return { previous, snapshot: undefined };
  const snapshot = await snapshotEventCache(queryClient);
  const patch = toOccurrencePatch({ start, end, allDay });
  mapCachedEvents(queryClient, (events) =>
    events.map((candidate) =>
      candidate.id === id ? { ...candidate, ...patch } : candidate,
    ),
  );
  return { previous, snapshot };
}

function isAtOrAfter(event: CalendarEvent, instant: Date | string) {
  return new Date(event.start).getTime() >= new Date(instant).getTime();
}

function isAffectedByScope(
  candidate: CalendarEvent,
  event: CalendarEvent,
  scope: RecurrenceEditScope | RecurrenceDeleteScope,
): boolean {
  if (candidate.id === event.id) return true;
  if (scope === "this_only") return false;
  const target = resolveRecurringEventTarget(event);
  if (!target || !isRecurringSeriesMember(candidate, target.parentEventId)) {
    return false;
  }
  return scope === "all" || isAtOrAfter(candidate, event.start);
}

export function persistRecurringEventEdit(
  input: EditRecurringEventInput,
): Promise<CalendarEvent> {
  return editRecurringWith(calendarApiService, input);
}

export function persistRecurringEventDelete(
  input: DeleteRecurringEventInput,
): Promise<string | null> {
  return deleteRecurringWith(calendarApiService, input);
}

/** Refreshes every loaded list a single event can be in: its month, the neighbours padded with its days, and the upcoming and day lists. */
export function invalidateEventRanges(
  queryClient: QueryClient,
  start?: Date | string | null,
  end?: Date | string | null,
  timezone?: string | null,
) {
  if (!start) {
    queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
    return;
  }
  const resolvedTimezone = resolveTimezone(timezone);
  // A refetch that fails shows in its own query.
  invalidateEventRangesTouching(
    queryClient,
    { start: new Date(start), end: new Date(end ?? start) },
    (queryKey) => eventsQueryRange(queryKey, resolvedTimezone),
  ).catch(() => undefined);
}

interface UseCalendarDataOptions {
  cacheTimeout?: number;
  autoRefetch?: boolean;
  timezone?: string | null;
  initialDate?: Date;
  view?: CalendarView;
}

export interface UseCalendarDataReturn {
  events: CalendarEvent[];
  calendars: Calendar[];
  categories: EventCategory[];

  eventsLoading: boolean;
  calendarsLoading: boolean;
  categoriesLoading: boolean;

  /** Something the calendar needs was never loaded; `retryLoad` asks for just that again. */
  loadFailed: boolean;
  retryLoad: () => void;

  refetchEvents: (dateRange?: DateRange) => Promise<void>;
  refetchCalendars: () => Promise<Calendar[]>;

  createEvent: (event: CreateEventRequest) => Promise<CalendarEvent>;
  updateEvent: (
    id: string,
    event: UpdateEventRequest,
  ) => Promise<CalendarEvent>;
  /** Resolves to the trash entry an Undo can restore, or null when the delete was permanent. */
  deleteEvent: (id: string) => Promise<string | null>;
  editRecurringEvent: (input: EditRecurringEventInput) => Promise<CalendarEvent>;
  deleteRecurringEvent: (input: DeleteRecurringEventInput) => Promise<string | null>;
  createCalendar: (calendar: CreateCalendarRequest) => Promise<Calendar>;
  updateCalendar: (
    id: string,
    calendar: UpdateCalendarRequest,
  ) => Promise<Calendar>;
  deleteCalendar: (
    id: string,
    action?: DeleteCalendarAction,
    targetCalendarId?: string,
  ) => Promise<void>;
  setMonth: (date: Date) => void;

  prefetchRange: (range: DateRange) => void;
  subscribeToCachedEvents: (onChange: () => void) => () => void;
  getCachedEventsForRange: (range: DateRange) => CalendarEvent[] | undefined;
}

export function useCalendarData(
  options: UseCalendarDataOptions = {},
): UseCalendarDataReturn {
  const {
    cacheTimeout = DEFAULT_CACHE_TIMEOUT_MS,
    autoRefetch = true,
    timezone,
    initialDate,
    view,
  } = options;

  const queryClient = useQueryClient();

  const {
    events,
    eventsLoading,
    eventsFailed,
    setMonth,
    refetchEvents,
    rereadShownMonths,
    prefetchRange,
    subscribeToCachedEvents,
    getCachedEventsForRange,
  } = useCalendarEventsLoader({
    cacheTimeout,
    autoRefetch,
    preloadMonthsAhead: 2,
    timezone,
    initialDate,
    view,
  });


  const calendarsQuery = useQuery<Calendar[], ApiError>({
    ...calendarsQueryOptions(),
    enabled: autoRefetch,
    staleTime: cacheTimeout,
    // useApiRecovered below reads them again after a reconnect.
    refetchOnReconnect: false,
  });

  const categoriesQuery = useQuery<EventCategory[], ApiError>({
    queryKey: CATEGORIES_QUERY_KEY,
    queryFn: () => calendarApiService.getCategories(),
    enabled: autoRefetch,
    staleTime: cacheTimeout,
  });


  useApiRecovered(() =>
    Promise.all([
      rereadShownMonths(),
      queryClient.invalidateQueries({ queryKey: CALENDARS_QUERY_KEY }),
    ]),
  );

  const createEventMutation = useMutation({
    mutationFn: (event: CreateEventRequest) =>
      calendarApiService.createEvent(event),
    onSuccess: (_data, variables) => {
      if (hasRecurrence(variables)) {
        queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
        return;
      }
      invalidateEventRanges(
        queryClient,
        variables.start,
        variables.end,
        timezone,
      );
    },
  });

  const updateEventMutation = useMutation({
    mutationFn: ({ id, event }: { id: string; event: UpdateEventRequest }) =>
      calendarApiService.updateEvent(id, event),
    onMutate: ({ id, event }) => patchCachedEventTiming(queryClient, id, event),
    onError: (_error, _input, context) => {
      undoEventChange(queryClient, context?.snapshot);
    },
    onSuccess: (_data, { id, event }, context) => {
      if (hasRecurrence(event)) {
        queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
        return;
      }
      // The pre-update copy, so the range the event left is refreshed too.
      const cached = context?.previous ?? findEventInCache(queryClient, id);
      if (hasRecurrence(cached)) {
        queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
        return;
      }
      if (!cached && (!event.start || !event.end)) {
        queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
        return;
      }
      if (cached) {
        invalidateEventRanges(queryClient, cached.start, cached.end, timezone);
      }
      if (event.start && event.end) {
        invalidateEventRanges(queryClient, event.start, event.end, timezone);
      } else if (event.start || event.end) {
        queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
      }
    },
    onSettled: () => resumeEventReads(queryClient),
  });

  const deleteEventMutation = useMutation({
    mutationFn: (id: string) => calendarApiService.deleteEvent(id),
    onMutate: async (id) => {
      const cached = findEventInCache(queryClient, id);
      const snapshot = await snapshotEventCache(queryClient);
      mapCachedEvents(queryClient, (events) => events.filter((candidate) => candidate.id !== id));
      return { cached, snapshot };
    },
    onError: (_error, _id, context) => {
      undoEventChange(queryClient, context?.snapshot);
    },
    onSuccess: (_data, _id, { cached }) => {
      if (cached?.externalId) {
        void queryClient.invalidateQueries({
          queryKey: invitationByExternalIdQueryKey(cached.externalId),
        });
      }
      if (!cached) {
        queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
        return;
      }
      if (hasRecurrence(cached)) {
        queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
        return;
      }
      invalidateEventRanges(queryClient, cached.start, cached.end, timezone);
    },
    // Not returned: the delete is done, and reading the whole trash again must not keep its panel open.
    onSettled: () => {
      resumeEventReads(queryClient);
      invalidateEventTrash(queryClient);
    },
  });

  const editRecurringEventMutation = useMutation({
    mutationFn: persistRecurringEventEdit,
    onMutate: async ({ event, scope, updates }) => {
      const snapshot = await snapshotEventCache(queryClient);
      const occurrencePatch = toOccurrencePatch(updates);
      const seriesPatch = toContentPatch(updates);
      mapCachedEvents(queryClient, (events) =>
        events.map((candidate) => {
          if (candidate.id === event.id) {
            return { ...candidate, ...occurrencePatch };
          }
          return isAffectedByScope(candidate, event, scope)
            ? { ...candidate, ...seriesPatch }
            : candidate;
        }),
      );
      return { snapshot };
    },
    onError: (_error, _input, context) => {
      undoEventChange(queryClient, context?.snapshot);
    },
    onSettled: (_data, _error, { event, scope, updates }) => {
      if (scope !== "this_only") {
        invalidateSeries(queryClient);
        return;
      }
      invalidateEventRanges(queryClient, event.start, event.end, timezone);
      if (updates.start) {
        invalidateEventRanges(
          queryClient,
          updates.start,
          updates.end,
          timezone,
        );
      }
      resumeEventReads(queryClient);
    },
  });

  const deleteRecurringEventMutation = useMutation({
    mutationFn: persistRecurringEventDelete,
    onMutate: async ({ event, scope }) => {
      const snapshot = await snapshotEventCache(queryClient);
      mapCachedEvents(queryClient, (events) =>
        events.filter(
          (candidate) => !isAffectedByScope(candidate, event, scope),
        ),
      );
      return { snapshot };
    },
    onError: (_error, _input, context) => {
      undoEventChange(queryClient, context?.snapshot);
    },
    onSettled: (_data, _error, { event, scope }) => {
      invalidateEventTrash(queryClient);
      if (scope === "this_only") {
        invalidateEventRanges(queryClient, event.start, event.end, timezone);
        resumeEventReads(queryClient);
        return;
      }
      invalidateSeries(queryClient);
    },
  });

  const createCalendarMutation = useMutation({
    mutationFn: (calendar: CreateCalendarRequest) =>
      calendarApiService.createCalendar(calendar),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: CALENDARS_QUERY_KEY });
      // Invalidate events too — new calendars (e.g. holiday) may have events
      queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
    },
  });

  const updateCalendarMutation = useMutation({
    mutationFn: ({
      id,
      calendar,
    }: {
      id: string;
      calendar: UpdateCalendarRequest;
    }) => calendarApiService.updateCalendar(id, calendar),
    onSuccess: () => {
      // Only refresh calendar metadata — visibility/name/color changes don't alter server-side events, so there is no need to re-fetch events here.
      queryClient.invalidateQueries({ queryKey: CALENDARS_QUERY_KEY });
    },
  });

  const deleteCalendarMutation = useMutation({
    // Offline it fails at once, so its confirmation never waits for the connection to return.
    networkMode: "always",
    mutationFn: ({
      id,
      action,
      targetCalendarId,
    }: {
      id: string;
      action?: DeleteCalendarAction;
      targetCalendarId?: string;
    }) =>
      calendarApiService.deleteCalendarAdvanced(id, action, targetCalendarId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: CALENDARS_QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY });
    },
  });

  const refetchCalendars = async () => {
    const res = await calendarsQuery.refetch();
    return res.data || [];
  };

  const retryLoad = () => {
    const failedLists = [calendarsQuery, categoriesQuery].filter((query) => query.isLoadingError);
    const reads = failedLists.map((query): Promise<unknown> => query.refetch());
    if (eventsFailed) reads.push(refetchEvents());
    Promise.all(reads).catch(() => undefined);
  };

  const createEvent = (event: CreateEventRequest) => createEventMutation.mutateAsync(event);

  const updateEvent = (id: string, event: UpdateEventRequest) =>
    updateEventMutation.mutateAsync({ id, event });

  const deleteEvent = async (id: string) =>
    (await deleteEventMutation.mutateAsync(id)).trashId ?? null;

  const editRecurringEvent = (input: EditRecurringEventInput) =>
    editRecurringEventMutation.mutateAsync(input);

  const deleteRecurringEvent = (input: DeleteRecurringEventInput) =>
    deleteRecurringEventMutation.mutateAsync(input);

  const createCalendar = (calendar: CreateCalendarRequest) =>
    createCalendarMutation.mutateAsync(calendar);

  const updateCalendar = (id: string, calendar: UpdateCalendarRequest) =>
    updateCalendarMutation.mutateAsync({ id, calendar });

  const deleteCalendar = async (
    id: string,
    action: DeleteCalendarAction = "delete_events",
    targetCalendarId?: string,
  ) => {
    await deleteCalendarMutation.mutateAsync({
      id,
      action,
      targetCalendarId,
    });
  };

  return {
    events,
    calendars: calendarsQuery.data || [],
    categories: categoriesQuery.data || [],

    eventsLoading,
    calendarsLoading: calendarsQuery.isLoading,
    categoriesLoading: categoriesQuery.isLoading,

    // Events show without their categories, as on native.
    loadFailed: eventsFailed || calendarsQuery.isLoadingError,
    retryLoad,

    refetchEvents,
    refetchCalendars,

    createEvent,
    updateEvent,
    deleteEvent,
    editRecurringEvent,
    deleteRecurringEvent,
    createCalendar,
    updateCalendar,
    deleteCalendar,

    setMonth,

    prefetchRange,
    subscribeToCachedEvents,
    getCachedEventsForRange,
  };
}
