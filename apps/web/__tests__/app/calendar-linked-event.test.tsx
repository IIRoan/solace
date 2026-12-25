/** @jest-environment jsdom */

import React, { act } from "react";
import { expect, it, jest } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import type { CalendarEvent } from "@workspace/calendar-core";

const mockEvent = (id: string, start: string) => ({ id, title: id, calendarId: "c1", start: new Date(start), end: new Date(start) });
const mockEvents = [mockEvent("december", "2026-12-20T18:00:00Z"), mockEvent("february", "2027-02-15T09:00:00Z")];
const mockOpenEventEditor = jest.fn();
const mockSession = { data: { user: { id: "user-1" } }, isPending: false };
const mockSettings = { settings: { timezone: "Europe/Amsterdam" }, loading: false };

jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: {
    getEvents: async (start: Date, end: Date) => ({ events: mockEvents.filter((event) => event.start >= start && event.start <= end) }),
    getEvent: async (id: string) => mockEvents.find((event) => event.id === id),
    getCalendars: async () => [],
    getCategories: async () => [],
  },
}));
jest.mock("lucide-react", () => new Proxy({ __esModule: true }, { get: () => () => null }));
jest.mock("next/dynamic", () => () => () => null);
jest.mock("next/navigation", () => ({
  usePathname: () => "/calendar",
  useSearchParams: () => new URLSearchParams("eventId=february"),
}));
jest.mock("@/lib/auth-client", () => ({ useSession: () => mockSession }));
jest.mock("@/hooks/use-smooth-router", () => ({ useSmoothRouter: () => ({}) }));
jest.mock("@/hooks/use-settings", () => ({ useSettings: () => mockSettings }));
jest.mock("@/hooks/use-subscriptions", () => ({ useFeedSyncWhileOpen: () => undefined }));
jest.mock("@/hooks/use-command-palette", () => ({ useCommandPalette: () => ({ open: false }) }));
jest.mock("@/components/riftbound-calendar-sync", () => ({ RiftboundCalendarSync: () => null }));
jest.mock("@/components/command-palette-context", () => ({
  CommandPaletteProvider: ({ children }: { children: React.ReactNode }) => children,
  useCommandPalette: () => ({ openEventEditor: mockOpenEventEditor }),
}));
jest.mock("@/components/calendar-column", () => ({}));
jest.mock("@/components/calendar-event-panel", () => ({}));
jest.mock("@/components/calendar-with-data", () => ({}));
jest.mock("@/components/calendar-search", () => ({}));
jest.mock("@/components/workspace/connection-status-card", () => ({}));
jest.mock("@/components/workspace/next-mail-card", () => ({}));
jest.mock("@/components/command-palette/recurring-scope-modal", () => ({}));
jest.mock("@workspace/ui/components/ui/logo-spinner", () => ({ PageLoadingOverlay: () => null }));

import { CalendarShell } from "@/app/(app)/calendar/_client";
import { useSharedCalendarData } from "@/components/calendar-data-provider";
import { useCalendarContext } from "@workspace/ui/components/calendar";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("moves the calendar to a linked event in another month, so the grid and its events stay together", async () => {
  window.history.replaceState(null, "", "/calendar?date=2026-12-25&eventId=february");
  let shown: { date: Date; events: CalendarEvent[] } | undefined;
  function Grid() {
    const date = useCalendarContext().currentDate;
    const { events } = useSharedCalendarData();
    React.useEffect(() => {
      shown = { date, events };
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <CalendarShell>
          <Grid />
        </CalendarShell>
      </QueryClientProvider>,
    ),
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

  expect(mockOpenEventEditor).toHaveBeenCalledWith(expect.objectContaining({ id: "february" }), { eventViewMode: "view" });
  expect(shown?.events.map(({ id }) => id)).toEqual(["february"]);
  expect(shown?.date).toEqual(new Date("2027-02-15T09:00:00Z"));
  act(() => root.unmount());
});
