/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CalendarEvent } from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { activateSessionData, suspendSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import { beginEventWrite, editedEventOutcome, settleEventWrite } from "@/lib/pending-event-writes";
import { useEventSheetEvent } from "./use-event-sheet-queries";

const mockGetEvent = jest.fn<Promise<CalendarEvent>, [string]>();

jest.mock("@workspace/native-core/lib/api", () => ({
  calendarApiService: { getEvent: (id: string) => mockGetEvent(id) },
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const OCCURRENCE_ID = "series-1_2026-11-03T09:00:00.000Z";

const series = {
  id: "series-1",
  title: "Standup",
  calendarId: "cal-1",
  userId: "user-1",
  recurrence: '{"frequency":"weekly","interval":1}',
  start: new Date("2026-10-06T09:00:00.000Z"),
  end: new Date("2026-10-06T09:30:00.000Z"),
} as CalendarEvent;

const occurrence = {
  ...series,
  id: OCCURRENCE_ID,
  parentEventId: "series-1",
  isRecurringInstance: true,
  start: new Date("2026-11-03T09:00:00.000Z"),
  end: new Date("2026-11-03T09:30:00.000Z"),
} as CalendarEvent;

function Harness({ queryClient, onEvent }: { queryClient: QueryClient; onEvent: (event?: CalendarEvent) => void }) {
  return (
    <QueryClientProvider client={queryClient}>
      <Probe onEvent={onEvent} />
    </QueryClientProvider>
  );
}

const OPENED = { type: "view", eventId: OCCURRENCE_ID } as const;

function Probe({ onEvent }: { onEvent: (event?: CalendarEvent) => void }) {
  const { event } = useEventSheetEvent(OPENED, true);
  useEffect(() => onEvent(event));
  return null;
}

let root: Root;
let queryClient: QueryClient;
let seen: (CalendarEvent | undefined)[];

beforeEach(() => {
  mockGetEvent.mockReset();
  seen = [];
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
});

async function loadedEvent(): Promise<CalendarEvent | undefined> {
  let latest: CalendarEvent | undefined;
  await act(async () => {
    root.render(<Harness queryClient={queryClient} onEvent={(event) => { latest = event; }} />);
  });
  await act(async () => {
    await mockGetEvent.mock.results[0]?.value;
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return latest;
}

describe("useEventSheetEvent", () => {
  it("keeps the tapped occurrence when the API answers with its series", async () => {
    mockGetEvent.mockResolvedValue(series);
    queryClient.setQueryData(QUERY_KEYS.events("2026-11-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"), {
      events: [occurrence],
    });

    const event = await loadedEvent();

    expect(mockGetEvent).toHaveBeenCalledWith(OCCURRENCE_ID);
    expect(event).toMatchObject({ id: OCCURRENCE_ID, start: occurrence.start });
  });

  it("labels an uncached series answer with the tapped id so recurring edits find the occurrence", async () => {
    mockGetEvent.mockResolvedValue(series);

    const event = await loadedEvent();

    expect(event).toMatchObject({ id: OCCURRENCE_ID, recurrence: series.recurrence });
    // The series' own dates belong to its first occurrence; saved from here they would move the whole series.
    expect(event).toMatchObject({ start: occurrence.start, end: occurrence.end, parentEventId: "series-1" });
  });

  it("waits for an unsaved change, then follows an occurrence to the row of its own", async () => {
    activateSessionData("user-1");
    const range = QUERY_KEYS.events("2026-11-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
    queryClient.setQueryData(range, { events: [occurrence] });
    const child = { ...occurrence, id: "child-1", isRecurringInstance: false, recurrence: null, title: "Moved standup" };
    mockGetEvent.mockResolvedValue(child);
    try {
      const write = beginEventWrite(queryClient, occurrence, "this_only");
      expect(await loadedEvent()).toMatchObject({ id: OCCURRENCE_ID, start: occurrence.start });
      expect(mockGetEvent).not.toHaveBeenCalled();

      await act(async () => {
        settleEventWrite(queryClient, write, { saved: child, touched: [undefined, child] });
      });
      expect(await loadedEvent()).toMatchObject({ id: "child-1", title: "Moved standup" });
      expect(mockGetEvent).toHaveBeenCalledWith("child-1");
    } finally {
      suspendSessionData();
    }
  });

  it("shows the occurrence's own row, never its whole series, before the row's details load", async () => {
    activateSessionData("user-1");
    queryClient.setQueryData(QUERY_KEYS.events("2026-11-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"), { events: [occurrence] });
    queryClient.setQueryData(QUERY_KEYS.eventDetail(OCCURRENCE_ID), series);
    const child = { ...occurrence, id: "child-1", isRecurringInstance: false, recurrence: null };
    mockGetEvent.mockReturnValue(new Promise(() => undefined));
    try {
      const write = beginEventWrite(queryClient, occurrence, "this_only");
      await act(async () => {
        root.render(<Harness queryClient={queryClient} onEvent={(event) => { seen.push(event); }} />);
      });
      await act(async () => {
        settleEventWrite(queryClient, write, { saved: child, touched: [undefined, child] });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(seen.at(-1)).toMatchObject({ id: "child-1", start: occurrence.start });
      expect(seen.filter((event) => event?.start !== occurrence.start)).toEqual([]);
    } finally {
      suspendSessionData();
    }
  });

  it.each([
    ["the split-off half", "this_and_future", { id: "half-1", start: occurrence.start, end: occurrence.end }],
    ["the moved series", "all", { id: "series-1", start: series.start, end: series.end }],
  ] as const)("never goes blank while details stay open on %s", async (_name, scope, saved) => {
    activateSessionData("user-1");
    queryClient.setQueryData(QUERY_KEYS.events("2026-11-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"), { events: [occurrence] });
    mockGetEvent.mockReturnValue(new Promise(() => undefined));
    const times = { start: "2026-11-03T11:00:00.000Z", end: "2026-11-03T11:30:00.000Z" };
    try {
      const write = beginEventWrite(queryClient, occurrence, scope);
      await act(async () => {
        root.render(<Harness queryClient={queryClient} onEvent={(event) => { seen.push(event); }} />);
      });
      const answer = { ...series, ...saved, title: "Renamed standup" };
      await act(async () => {
        settleEventWrite(queryClient, write, editedEventOutcome(write, scope, answer, times));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(seen.at(-1)).toMatchObject({ title: "Renamed standup" });
      expect(seen).not.toContain(undefined);
    } finally {
      suspendSessionData();
    }
  });

  it("shows a second change that is still on its way after the first gave the occurrence its row", async () => {
    activateSessionData("user-1");
    const range = QUERY_KEYS.events("2026-11-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
    const noon = new Date("2026-11-03T12:00:00.000Z");
    queryClient.setQueryData(range, { events: [occurrence] });
    const child = { ...occurrence, id: "child-1", isRecurringInstance: false, recurrence: null };
    try {
      const first = beginEventWrite(queryClient, occurrence, "this_only");
      beginEventWrite(queryClient, occurrence, "this_only");
      queryClient.setQueryData(range, { events: [{ ...occurrence, start: noon }] });
      await act(async () => {
        settleEventWrite(queryClient, first, { saved: child, touched: [undefined, child] });
      });
      expect(await loadedEvent()).toMatchObject({ start: noon });
      expect(mockGetEvent).not.toHaveBeenCalled();
    } finally {
      suspendSessionData();
    }
  });
});
