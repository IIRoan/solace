/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { listContentFromTitle, type CalendarEvent } from "@workspace/calendar-core";
import type { EventSheetMode } from "@/components/event/EventSheet";
import { useNativeListEventSheet } from "./use-lists";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mockKeep = jest.fn();
const mockOpen = jest.fn<void, [EventSheetMode]>();
jest.mock("@workspace/calendar-client/use-lists", () => ({ useListPlanned: () => ({ mutate: mockKeep }) }));
jest.mock("@workspace/native-core/lib/api", () => ({
  calendarApiService: { listDateEventId: async () => "series-1", getEvent: async () => ({ id: "series-1" }) },
}));
jest.mock("@workspace/native-core/lib/constants", () => ({}));
jest.mock("@workspace/native-core/hooks/use-native-user-settings", () => ({ useNativeUserSettings: () => ({}) }));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({ useAuth: () => ({}) }));
jest.mock("@workspace/native-core/providers/E2eeProvider", () => ({}));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({}));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock("@/lib/lists-sealed-store", () => ({}));
jest.mock("@/providers/SheetProvider", () => ({ useSheet: () => ({ openEventSheet: mockOpen }) }));

const planned = { id: "plan-1", start: "2027-01-08T19:00:00.000Z", end: "2027-01-08T21:00:00.000Z" };
const saved = (id: string) =>
  ({ id, start: new Date("2027-01-09T19:00:00.000Z"), end: new Date("2027-01-09T21:00:00.000Z") }) as CalendarEvent;

it("moves a date with its own event, not with one occurrence that got a row of its own", async () => {
  let openDate: ReturnType<typeof useNativeListEventSheet> | undefined;
  function Probe() {
    const value = useNativeListEventSheet();
    useEffect(() => {
      openDate = value;
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Probe />
      </QueryClientProvider>,
    ),
  );
  await act(async () => openDate?.("idea-1", { ...listContentFromTitle("Dinner", "date"), planned }));
  const mode = mockOpen.mock.calls[0]?.[0];
  if (mode?.type !== "edit") throw new Error("Expected the date's event to open");

  mode.onSaved?.(saved("occurrence-1"));
  expect(mockKeep).not.toHaveBeenCalled();
  mode.onSaved?.(saved("series-1"));
  expect(mockKeep).toHaveBeenCalledWith({
    id: "idea-1",
    planned: { id: "plan-1", start: "2027-01-09T19:00:00.000Z", end: "2027-01-09T21:00:00.000Z" },
  });
  act(() => root.unmount());
});
