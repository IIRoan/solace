/** @jest-environment jsdom */

import React, { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EventsResponse } from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { CalendarViewProvider, useCalendarView } from "../providers/CalendarViewProvider";
import { useCalendarScreenEvents } from "./use-calendar-screen-queries";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mockEvents = jest.fn<Promise<EventsResponse>, []>();
jest.mock("@workspace/native-core/lib/api", () => ({
  calendarApiService: { getEvents: () => mockEvents() },
}));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({}));

const start = new Date("2026-03-01T10:00:00Z");
const end = new Date("2026-03-01T11:00:00Z");
function response(title: string): EventsResponse {
  return {
    events: [{ id: "one", userId: "owner", calendarId: "main", title,
      start: new Date(start), end: new Date(end), createdAt: new Date(start), updatedAt: new Date(start) }],
    calendars: [],
    categories: [],
  };
}

function Events() {
  useCalendarScreenEvents({ start, end, enabled: true, seed: undefined });
  return null;
}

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
