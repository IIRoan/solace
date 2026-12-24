/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import type { CalendarEvent } from "@workspace/calendar-core";

jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: { deleteEvent: jest.fn(), deleteRecurringEvent: jest.fn(), editRecurringEvent: jest.fn(), getEvent: jest.fn() },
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
