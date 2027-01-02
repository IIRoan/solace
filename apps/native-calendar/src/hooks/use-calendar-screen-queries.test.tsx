/** @jest-environment jsdom */

import React, { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { reportReachability, type CalendarEvent, type EventsResponse } from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { CalendarViewProvider, useCalendarView } from "@/providers/CalendarViewProvider";
import { activateSessionData, suspendSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import { beginEventWrite, settleEventWrite } from "@/lib/pending-event-writes";
import { refetchAfterWrites, useCalendarScreenEvents, useRefreshAfterOutage } from "./use-calendar-screen-queries";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mockEvents = jest.fn<Promise<EventsResponse>, []>();
jest.mock("@workspace/native-core/lib/api", () => ({
  calendarApiService: { getEvents: () => mockEvents() },
}));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({}));

const start = new Date("2026-03-01T10:00:00Z");
const end = new Date("2026-03-01T11:00:00Z");
const one = (title = "One"): CalendarEvent => ({ id: "one", userId: "owner", calendarId: "main", title,
  start: new Date(start), end: new Date(end), createdAt: new Date(start), updatedAt: new Date(start) });
function response(title: string): EventsResponse {
  return {
    events: [one(title)],
    calendars: [],
    categories: [],
  };
}

function Events() {
  useCalendarScreenEvents({ start, end, page: { start, end }, enabled: true, seed: undefined });
  useRefreshAfterOutage();
  return null;
}

it("reads the range again on return once it is stale and after an outage, but never over an unsaved change", async () => {
  jest.useFakeTimers();
  activateSessionData("owner");
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } });
  const root = createRoot(document.createElement("div"));
  mockEvents.mockClear().mockImplementation(async () => response("One"));
  const step = (change: () => void) => act(async () => {
    change();
    await jest.advanceTimersByTimeAsync(0);
  });
  const returnToApp = () => step(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  const outage = () => step(() => {
    reportReachability("api", false);
    reportReachability("api", true);
  });
  try {
    await step(() => root.render(<QueryClientProvider client={client}><Events /></QueryClientProvider>));
    await returnToApp();
    expect(mockEvents).toHaveBeenCalledTimes(1);
    await act(async () => jest.advanceTimersByTimeAsync(61_000));
    await returnToApp();
    expect(mockEvents).toHaveBeenCalledTimes(2);
    await outage();
    expect(mockEvents).toHaveBeenCalledTimes(3);

    await act(async () => jest.advanceTimersByTimeAsync(61_000));
    const elsewhere = { ...one(), start: new Date("2027-01-01T10:00:00Z"), end: new Date("2027-01-01T11:00:00Z") };
    const write = beginEventWrite(client, one());
    const pulled = { refetch: jest.fn(async () => undefined) };
    await step(() => refetchAfterWrites([pulled]));
    expect(pulled.refetch).not.toHaveBeenCalled();
    await returnToApp();
    await outage();
    expect(mockEvents).toHaveBeenCalledTimes(3);
    // The outage hid changes from everywhere, so its refresh is put off, not dropped.
    await step(() => settleEventWrite(client, write, { touched: [elsewhere] }));
    expect(pulled.refetch).toHaveBeenCalledTimes(1);
    expect(mockEvents).toHaveBeenCalledTimes(4);
  } finally {
    act(() => root.unmount());
    client.clear();
    suspendSessionData();
    focusManager.setFocused(undefined);
    jest.useRealTimers();
  }
});

it("retains the range on an identical refetch but publishes a changed event", async () => {
  const client = new QueryClient();
  const root = createRoot(document.createElement("div"));
  const queryKey = QUERY_KEYS.events(start.toISOString(), end.toISOString());
  mockEvents.mockResolvedValueOnce(response("One")).mockResolvedValueOnce(response("One")).mockResolvedValueOnce(response("Two"));
  try {
    await act(async () => {
      root.render(<QueryClientProvider client={client}><Events /></QueryClientProvider>);
    });
    const first = client.getQueryData(queryKey);
    expect(first).toEqual(response("One"));
    await act(async () => client.refetchQueries({ queryKey }));
    expect(client.getQueryData(queryKey)).toBe(first);
    await act(async () => client.refetchQueries({ queryKey }));
    expect(client.getQueryData(queryKey)).toEqual(response("Two"));
  } finally {
    act(() => root.unmount());
    client.clear();
  }
});

it("keeps showing a page that was loaded ahead when the pages beside it cannot be read", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.createElement("div"));
  const month = (from: string, to: string) => ({ start: new Date(from), end: new Date(to) });
  const march = month("2026-03-01T00:00:00Z", "2026-04-01T00:00:00Z");
  const april = month("2026-04-01T00:00:00Z", "2026-05-01T00:00:00Z");
  const seen = jest.fn<void, [{ titles: (string | undefined)[] | undefined; isLoadingError: boolean }]>();
  function Page({ page }: { page: typeof march }) {
    const { data, isLoadingError } = useCalendarScreenEvents({
      start: march.start, end: new Date("2026-08-01T00:00:00Z"), page, enabled: true, seed: undefined,
    });
    useLayoutEffect(() => seen({ titles: data?.events.map(({ title }) => title), isLoadingError }));
    return null;
  }
  mockEvents.mockReset().mockRejectedValue(new Error("Offline"));
  client.setQueryData(QUERY_KEYS.events(march.start.toISOString(), march.end.toISOString()), response("One"));
  const show = async (page: typeof march) => {
    await act(async () => root.render(<QueryClientProvider client={client}><Page page={page} /></QueryClientProvider>));
    // TanStack tells its readers in a later task, which act does not wait for.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  };
  try {
    await show(march);
    expect(seen).toHaveBeenLastCalledWith({ titles: ["One"], isLoadingError: false });
    await show(april);
    expect(seen).toHaveBeenLastCalledWith({ titles: undefined, isLoadingError: true });
  } finally {
    act(() => root.unmount());
    client.clear();
  }
});

function ViewProbe({ observe }: { observe: (view: string) => void }) {
  const { activeView } = useCalendarView();
  useLayoutEffect(() => observe(activeView), [activeView, observe]);
  return null;
}

it("renders the cached default immediately and follows later preference changes", () => {
  const client = new QueryClient();
  const root = createRoot(document.createElement("div"));
  const observe = jest.fn();
  client.setQueryData(QUERY_KEYS.settings(), { defaultView: "month" });
  try {
    act(() => {
      root.render(
        <QueryClientProvider client={client}>
          <CalendarViewProvider>
            <ViewProbe observe={observe} />
          </CalendarViewProvider>
        </QueryClientProvider>,
      );
    });
    expect(observe).toHaveBeenLastCalledWith("month");
    act(() => { client.setQueryData(QUERY_KEYS.settings(), { defaultView: "week" }); });
    expect(observe).toHaveBeenLastCalledWith("week");
    expect(observe).not.toHaveBeenCalledWith("day");
    act(() => client.clear());
    act(() => { client.setQueryData(QUERY_KEYS.settings(), { defaultView: "agenda" }); });
    expect(observe).toHaveBeenLastCalledWith("agenda");
  } finally {
    act(() => root.unmount());
    client.clear();
  }
});

it("asks for the dates of a newly arrived default view without updating the provider while the screen renders", async () => {
  const client = new QueryClient();
  const root = createRoot(document.createElement("div"));
  const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
  mockEvents.mockReset().mockResolvedValue(response("One"));
  function Screen() {
    const days = useCalendarView().activeView === "week" ? 7 : 1;
    const page = { start, end: new Date(start.getTime() + days * 86_400_000) };
    useCalendarScreenEvents({ ...page, page, enabled: true, seed: undefined });
    return null;
  }
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}><CalendarViewProvider><Screen /></CalendarViewProvider></QueryClientProvider>,
    ));
    await act(async () => { client.setQueryData(QUERY_KEYS.settings(), { defaultView: "week" }); });
    expect(mockEvents).toHaveBeenCalledTimes(2);
    expect(errors).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    client.clear();
    errors.mockRestore();
  }
});
