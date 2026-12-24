/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import {
  REACHABILITY_RETRY_MS,
  registerReachabilityProbe,
  reportReachability,
  type CalendarEvent,
} from "@workspace/calendar-core";

jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: {
    getEvents: jest.fn(),
    getCalendars: jest.fn(),
    getCategories: jest.fn(),
    updateEvent: jest.fn(),
  },
}));

import { calendarApiService } from "@/lib/calendar-api-service";
import { webQueryKeys } from "@/lib/query-keys";
import { useCalendarData } from "@/hooks/use-calendar-data";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const api = jest.mocked(calendarApiService);
const JUNE = new Date("2026-06-10T09:00:00Z");
const EVENTS = { categories: [], calendars: [] };

function standup(title: string): CalendarEvent {
  return {
    id: "standup",
    title,
    start: JUNE,
    end: new Date("2026-06-10T10:00:00Z"),
    calendarId: "calendar-1",
    userId: "user-1",
    createdAt: JUNE,
    updatedAt: JUNE,
  };
}

let queryClient: QueryClient;
let root: Root;
let data: ReturnType<typeof useCalendarData>;

function Harness() {
  const value = useCalendarData({ timezone: "UTC", initialDate: JUNE });
  React.useEffect(() => {
    data = value;
  });
  return null;
}

const step = (change: () => void) =>
  act(async () => {
    change();
    await jest.advanceTimersByTimeAsync(0);
  });
const wait = (ms: number) => act(async () => jest.advanceTimersByTimeAsync(ms));
const outage = () =>
  step(() => {
    reportReachability("api", false);
    reportReachability("api", true);
  });
/** The months asked for since the last look, by the middle of each range. */
const monthsRead = () => {
  const months = api.getEvents.mock.calls.map(([start, end]) =>
    new Date((start.getTime() + end.getTime()) / 2).toISOString().slice(0, 7),
  );
  api.getEvents.mockClear();
  return months.sort();
};
/** The mini calendar beside the calendar draws six weeks from the months already loaded. */
const showMiniCalendar = (start: string, end: string) =>
  data.getCachedEventsForRange({ start: new Date(start), end: new Date(end) });
const isMarkedOld = (month: string) =>
  queryClient.getQueryState(webQueryKeys.monthEvents(month, "UTC"))?.isInvalidated;

beforeEach(async () => {
  jest.useFakeTimers();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  api.getEvents.mockImplementation(async () => ({ ...EVENTS, events: [standup("Before")] }));
  api.getCalendars.mockResolvedValue([]);
  api.getCategories.mockResolvedValue([]);
  root = createRoot(document.createElement("div"));
  await step(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>,
    ),
  );
  await wait(1000);
  showMiniCalendar("2026-06-01", "2026-07-12");
  expect(monthsRead()).toEqual(["2026-04", "2026-05", "2026-06", "2026-07", "2026-08"]);
  api.getCalendars.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  reportReachability("api", true);
  queryClient.clear();
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
  jest.resetAllMocks();
});

describe("useCalendarData after an outage", () => {
  it("reads the months on screen and the calendars again once, and only marks the hidden ones", async () => {
    await step(() => reportReachability("api", false));
    expect(monthsRead()).toEqual([]);
    api.getEvents.mockImplementation(async () => ({ ...EVENTS, events: [standup("Changed elsewhere")] }));
    await step(() => reportReachability("api", true));

    expect(data.events.map(({ title }) => title)).toEqual(["Changed elsewhere"]);
    expect(monthsRead()).toEqual(["2026-06", "2026-07"]);
    expect(api.getCalendars).toHaveBeenCalledTimes(1);
    expect(["2026-04", "2026-05", "2026-06", "2026-07"].map(isMarkedOld)).toEqual([true, true, false, false]);

    await wait(180_000);
    expect(monthsRead()).toEqual([]);
    // The mini calendar can be on another month than the calendar.
    showMiniCalendar("2026-08-31", "2026-10-11");
    await outage();
    expect(monthsRead()).toEqual(["2026-06", "2026-08", "2026-09", "2026-10"]);
  });

  it("keeps the events on screen while it reads, and when that read fails", async () => {
    let refuse: (error: Error) => void = () => undefined;
    api.getEvents.mockImplementation(() => new Promise((_, reject) => { refuse = reject; }));
    await outage();
    expect(data).toMatchObject({ eventsLoading: false, loadFailed: false });
    expect(data.events.map(({ title }) => title)).toEqual(["Before"]);
    await step(() => refuse(new Error("Busy")));
    expect(data).toMatchObject({ eventsLoading: false, loadFailed: false });
    expect(data.events.map(({ title }) => title)).toEqual(["Before"]);
  });

  it("waits for a change that is still being saved, so the old time never comes back over it", async () => {
    const moved = { ...standup("Before"), start: new Date("2026-06-11T09:00:00Z"), end: new Date("2026-06-11T10:00:00Z") };
    let answer: (event: CalendarEvent) => void = () => undefined;
    api.updateEvent.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await step(() => void data.updateEvent("standup", { start: moved.start.toISOString(), end: moved.end.toISOString() }));
    await outage();
    await outage();
    expect(monthsRead()).toEqual([]);
    expect(data.events[0]?.start).toEqual(moved.start);

    api.getEvents.mockImplementation(async () => ({ ...EVENTS, events: [moved] }));
    await step(() => answer(moved));
    // The save itself reads its month again as well.
    expect([...new Set(monthsRead())]).toEqual(["2026-06", "2026-07"]);
    expect(data.events[0]?.start).toEqual(moved.start);
  });

  it("does not ask again by itself when the read after an outage reaches no server either", async () => {
    const stopProbing = registerReachabilityProbe("api", async () => reportReachability("api", true));
    api.getEvents.mockImplementation(async () => {
      reportReachability("api", false);
      throw new Error("Service unavailable");
    });
    await outage();
    expect(monthsRead()).toHaveLength(2);
    await wait(REACHABILITY_RETRY_MS * 2);
    expect(monthsRead()).toEqual([]);
    // The check of the connection keeps succeeding, so only a growing pause keeps these reads rare.
    await wait(20 * 60_000);
    expect(monthsRead().length).toBeLessThanOrEqual(12);

    api.getEvents.mockImplementation(async () => ({ ...EVENTS, events: [standup("Back")] }));
    await wait(5 * 60_000 + REACHABILITY_RETRY_MS);
    expect(monthsRead()).toHaveLength(2);
    expect(data.events.map(({ title }) => title)).toEqual(["Back"]);
    await wait(5 * 60_000);
    expect(monthsRead()).toEqual([]);
    stopProbing();
  });

  it("does not take the answer to a request from before the outage for a new one", async () => {
    let answerOld: (response: typeof EVENTS & { events: CalendarEvent[] }) => void = () => undefined;
    api.getEvents.mockImplementationOnce(() => new Promise((resolve) => { answerOld = resolve; }));
    await step(() => void data.refetchEvents());
    api.getEvents.mockImplementation(async () => ({ ...EVENTS, events: [standup("Changed elsewhere")] }));
    await outage();
    await step(() => answerOld({ ...EVENTS, events: [standup("Before")] }));
    expect(data.events.map(({ title }) => title)).toEqual(["Changed elsewhere"]);
  });

  it("does not wait for a month whose first request was still out when the outage came", async () => {
    let answerOld: (response: typeof EVENTS & { events: CalendarEvent[] }) => void = () => undefined;
    queryClient.removeQueries({ queryKey: webQueryKeys.monthEvents("2026-06", "UTC") });
    api.getEvents.mockImplementationOnce(() => new Promise((resolve) => { answerOld = resolve; }));
    await step(() => void data.refetchEvents());
    api.getEvents.mockImplementation(async () => ({ ...EVENTS, events: [standup("Changed elsewhere")] }));
    await outage();
    await step(() => answerOld({ ...EVENTS, events: [standup("Before")] }));
    expect(data.events.map(({ title }) => title)).toEqual(["Changed elsewhere"]);
  });

  it("leaves out the months of a mini calendar that has closed", async () => {
    const close = data.subscribeToCachedEvents(() => undefined);
    showMiniCalendar("2026-08-31", "2026-10-11");
    close();
    await outage();
    expect(monthsRead()).toEqual(["2026-06"]);
  });

  it("reads again when the browser itself was offline, and only once when the API was gone too", async () => {
    await step(() => onlineManager.setOnline(false));
    expect(monthsRead()).toEqual([]);
    await step(() => onlineManager.setOnline(true));
    expect(monthsRead()).toEqual(["2026-06", "2026-07"]);

    await step(() => {
      reportReachability("api", false);
      onlineManager.setOnline(false);
    });
    await step(() => onlineManager.setOnline(true));
    expect(monthsRead()).toEqual([]);
    await step(() => reportReachability("api", true));
    expect(monthsRead()).toEqual(["2026-06", "2026-07"]);
  });

  it("asks once when the browser was offline so long that what it shows is out of date", async () => {
    await step(() => onlineManager.setOnline(false));
    await wait(60 * 60_000);
    expect([monthsRead(), api.getCalendars.mock.calls.length]).toEqual([[], 0]);
    await step(() => onlineManager.setOnline(true));
    expect(monthsRead()).toEqual(["2026-06", "2026-07"]);
    expect(api.getCalendars).toHaveBeenCalledTimes(1);
  });

  it("stops with the calendar", async () => {
    act(() => root.unmount());
    root = createRoot(document.createElement("div"));
    await outage();
    expect(monthsRead()).toEqual([]);
  });
});
