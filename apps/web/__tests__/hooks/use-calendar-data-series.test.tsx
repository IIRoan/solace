/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import type { CalendarEvent } from "@workspace/calendar-core";

jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: { deleteEvent: jest.fn(), deleteRecurringEvent: jest.fn(), editRecurringEvent: jest.fn(), getEvent: jest.fn(), updateEvent: jest.fn() },
}));

import { calendarApiService } from "@/lib/calendar-api-service";
import { useCalendarData, type UseCalendarDataReturn } from "@/hooks/use-calendar-data";
import { webQueryKeys } from "@/lib/query-keys";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = jest.mocked(calendarApiService);
const series = {
  id: "series-1",
  title: "Standup",
  recurrence: '{"frequency":"weekly","interval":1}',
  start: new Date("2026-06-01T09:00:00.000Z"),
  end: new Date("2026-06-01T09:30:00.000Z"),
} as CalendarEvent;
const event = {
  ...series,
  id: "series-1_2026-06-08T09:00:00.000Z",
  parentEventId: "series-1",
  isRecurringInstance: true,
  start: new Date("2026-06-08T09:00:00.000Z"),
  end: new Date("2026-06-08T09:30:00.000Z"),
} as CalendarEvent;

let root: Root;
let queryClient: QueryClient;
let calendar: UseCalendarDataReturn;

function Harness({ onReady }: { onReady: (value: UseCalendarDataReturn) => void }) {
  const value = useCalendarData({ autoRefetch: false });
  React.useEffect(() => {
    onReady(value);
  }, [value, onReady]);
  return null;
}

function capture(value: UseCalendarDataReturn) {
  calendar = value;
}

beforeEach(() => {
  jest.resetAllMocks();
  queryClient = new QueryClient();
  root = createRoot(document.createElement("div"));
  act(() => {
    root.render(<QueryClientProvider client={queryClient}><Harness onReady={capture} /></QueryClientProvider>);
  });
});

afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
});

describe("deleting an event", () => {
  const single = { ...series, id: "event-1", recurrence: null, start: new Date("2027-01-02T09:00:00Z"), end: new Date("2027-01-02T10:00:00Z") } as CalendarEvent;
  const december = webQueryKeys.monthEvents("2026-12", "Europe/Amsterdam");
  const upcoming = webQueryKeys.upcomingEvents("user-1");
  const shown = (key: readonly unknown[]) => queryClient.getQueryData<CalendarEvent[]>(key)?.map(({ id }) => id);

  beforeEach(() => {
    for (const key of [december, upcoming]) queryClient.setQueryData(key, [single, event]);
  });

  it("takes it out of every list and does not wait for the trash to be read again", async () => {
    api.deleteEvent.mockResolvedValue({ success: true, trashId: "trash-1" } as never);
    const readTrash = jest.fn(() => new Promise<never>(() => undefined));
    const stopReading = new QueryObserver(queryClient, { queryKey: webQueryKeys.eventTrash(), queryFn: readTrash, initialData: [], staleTime: Infinity }).subscribe(() => undefined);
    await act(async () => { await calendar.deleteEvent(single.id); });
    expect(shown(december)).toEqual([event.id]);
    expect(shown(upcoming)).toEqual([event.id]);
    expect(readTrash).toHaveBeenCalledTimes(1);
    stopReading();
  });

  it("puts it back when the delete fails", async () => {
    api.deleteEvent.mockRejectedValue(new Error("offline"));
    await act(async () => { await calendar.deleteEvent(single.id).catch(() => undefined); });
    expect(shown(december)).toEqual([single.id, event.id]);
  });
});

describe("changes that overlap", () => {
  const first = { ...series, id: "event-1", recurrence: null } as CalendarEvent;
  const second = { ...first, id: "event-2" } as CalendarEvent;
  const later = { start: "2026-06-03T09:00:00.000Z", end: "2026-06-03T09:30:00.000Z" };
  const june = webQueryKeys.monthEvents("2026-06", "Europe/Amsterdam");
  const distant = webQueryKeys.monthEvents("2027-05", "Europe/Amsterdam");
  let stored: CalendarEvent[];
  let stops: Array<() => void>;
  const show = (queryKey: readonly unknown[], queryFn: () => Promise<CalendarEvent[]>) =>
    stops.push(new QueryObserver(queryClient, { queryKey, queryFn, staleTime: Infinity, retry: false }).subscribe(() => undefined));
  const lists = (key: readonly unknown[]) => queryClient.getQueryData<CalendarEvent[]>(key)?.map(({ id, start }) => [id, start.toISOString()]);
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

  beforeEach(async () => {
    stored = [first, second];
    stops = [];
    show(june, async () => stored);
    await settle();
  });
  afterEach(() => stops.forEach((stop) => stop()));

  it("shows both events again when two deletes fail one after the other", async () => {
    const failures = [Promise.withResolvers<never>(), Promise.withResolvers<never>()];
    for (const { promise } of failures) api.deleteEvent.mockReturnValueOnce(promise);
    const deletes: Array<Promise<unknown>> = [];
    for (const { id } of stored) {
      await act(async () => { deletes.push(calendar.deleteEvent(id).catch(() => undefined)); });
    }
    expect(lists(june)).toEqual([]);
    for (const { reject } of failures) {
      await act(async () => { reject(new Error("refused")); });
    }
    await act(async () => { await Promise.all(deletes); });
    await settle();
    expect(lists(june)?.map(([id]) => id)).toEqual([first.id, second.id]);
  });

  it.each(["delete", "move"] as const)("keeps an event where it was moved while a %s of another one failed", async (action) => {
    const failure = Promise.withResolvers<never>();
    let failing: Promise<unknown> = Promise.resolve();
    if (action === "delete") api.deleteEvent.mockReturnValueOnce(failure.promise);
    else api.updateEvent.mockReturnValueOnce(failure.promise);
    await act(async () => {
      failing = (action === "delete" ? calendar.deleteEvent(first.id) : calendar.updateEvent(first.id, later)).catch(() => undefined);
    });
    api.updateEvent.mockImplementationOnce(async () => {
      stored = [first, { ...second, start: new Date(later.start), end: new Date(later.end) }];
      return stored[1] as never;
    });
    await act(async () => { await calendar.updateEvent(second.id, later); });
    await act(async () => { failure.reject(new Error("refused")); await failing; });
    await settle();
    expect(lists(june)).toEqual([[first.id, first.start.toISOString()], [second.id, later.start]]);
  });

  it.each(["delete", "move", "delete of one occurrence", "edit of one occurrence"] as const)("still loads another month whose first read a %s interrupted", async (action) => {
    const answers = [new Promise<CalendarEvent[]>(() => undefined), Promise.resolve([second])];
    const read = jest.fn(() => answers.shift() ?? Promise.resolve([second]));
    show(distant, read);
    api.deleteEvent.mockResolvedValue({ success: true } as never);
    api.updateEvent.mockResolvedValue(first as never);
    api.deleteRecurringEvent.mockResolvedValue({ success: true } as never);
    api.editRecurringEvent.mockResolvedValue(event as never);
    api.getEvent.mockResolvedValue(series as never);
    await act(async () => {
      if (action === "delete") await calendar.deleteEvent(first.id);
      else if (action === "move") await calendar.updateEvent(first.id, later);
      else if (action === "delete of one occurrence") await calendar.deleteRecurringEvent({ event, scope: "this_only" });
      else await calendar.editRecurringEvent({ event, scope: "this_only", updates: later });
    });
    await settle();
    expect(lists(distant)?.map(([id]) => id)).toEqual([second.id]);
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe("a change to more than one occurrence", () => {
  it.each(["an edit", "a delete"] as const)("reads the events search opens again after %s, because a split gives them another series", async (action) => {
    api.getEvent.mockResolvedValue(series as never);
    api.editRecurringEvent.mockResolvedValue({ ...series, id: "half-1" } as never);
    api.deleteRecurringEvent.mockResolvedValue({ success: true } as never);
    const corpus = webQueryKeys.unifiedSearchCalendarCorpus("user-1");
    queryClient.setQueryData(corpus, [event]);
    await act(async () => {
      if (action === "an edit") await calendar.editRecurringEvent({ event, scope: "this_and_future", updates: { title: "Retro" } });
      else await calendar.deleteRecurringEvent({ event, scope: "this_and_future" });
    });
    expect(queryClient.getQueryState(corpus)?.isInvalidated).toBe(true);
  });
});
