/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { storedEventId as mockStoredEventId, type CalendarEvent } from "@workspace/calendar-core";
import { useEventReminders } from "./use-event-reminders";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import type { EventFormFields } from "@/components/event/use-event-form-state";
import { activateSessionData, suspendSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import { useUpdateEventMutation } from "./use-event-sheet-mutations";

const SERIES_ID = "series-1";
const OCCURRENCE_A = `${SERIES_ID}_2026-11-03T09:00:00.000Z`;
const OCCURRENCE_B = `${SERIES_ID}_2026-11-10T09:00:00.000Z`;

const mockSeries = {
  id: SERIES_ID,
  title: "Standup",
  calendarId: "cal-1",
  userId: "user-1",
  recurrence: '{"frequency":"weekly","interval":1}',
  start: new Date("2026-10-06T09:00:00.000Z"),
  end: new Date("2026-10-06T09:30:00.000Z"),
} as CalendarEvent;

const occurrenceA = {
  ...mockSeries,
  id: OCCURRENCE_A,
  parentEventId: SERIES_ID,
  isRecurringInstance: true,
  start: new Date("2026-11-03T09:00:00.000Z"),
  end: new Date("2026-11-03T09:30:00.000Z"),
} as CalendarEvent;

// Stands in for the server: reminders live on the stored row, which an occurrence id resolves to.
const mockServerReminders: Record<string, number[]> = {};
let mockSaving: Promise<void> | undefined;
let mockUnreadable = false;

jest.mock("@workspace/native-core/lib/api", () => ({
  calendarApiService: {
    getEventNotifications: async (id: string) => mockUnreadable ? Promise.reject(new Error("unreachable")) : ({
      success: true,
      data: {
        notifications: (mockServerReminders[mockStoredEventId(id)] ?? []).map(
          (minutesBefore) => ({
            notificationType: "email",
            minutesBefore,
            isEnabled: true,
          }),
        ),
      },
    }),
    updateEventNotifications: async (
      id: string,
      notifications: { minutesBefore: number }[],
    ) => {
      mockServerReminders[id] = notifications.map((n) => n.minutesBefore);
      return { success: true };
    },
    getEvent: async () => mockSeries,
    editRecurringEvent: async () => {
      await mockSaving;
      return mockSeries;
    },
  },
}));

jest.mock("@workspace/native-core/providers/ToastProvider", () => ({
  useToast: () => ({ toast: () => undefined }),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type UpdateMutation = ReturnType<typeof useUpdateEventMutation>;

function Writer({ onMutation }: { onMutation: (mutation: UpdateMutation) => void }) {
  const mutation = useUpdateEventMutation({
    userEmail: "owner@solace.test",
    encryptReminderTitle: async () => undefined,
    recordUsage: () => undefined,
  });
  useEffect(() => onMutation(mutation));
  return null;
}

function Probe({
  onReminders,
  onMutation,
}: {
  onReminders: (reminders: number[]) => void;
  onMutation: (mutation: UpdateMutation) => void;
}) {
  const { reminders } = useEventReminders(OCCURRENCE_B, null);
  useEffect(() => onReminders(reminders));
  return <Writer onMutation={onMutation} />;
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  activateSessionData("user-1");
  mockServerReminders[SERIES_ID] = [10];
  mockSaving = undefined;
  mockUnreadable = false;
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
  suspendSessionData();
});

describe("useEventReminders", () => {
  it("shows another occurrence the reminders saved through a series edit", async () => {
    let reminders: number[] = [];
    let mutation: UpdateMutation | undefined;
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Probe
            onReminders={(next) => {
              reminders = next;
            }}
            onMutation={(next) => {
              mutation = next;
            }}
          />
        </QueryClientProvider>,
      );
    });
    await settle();
    expect(reminders).toEqual([10]);

    await act(async () => {
      await mutation?.mutateAsync({
        event: occurrenceA,
        editScope: "all",
        fields: {} as EventFormFields,
        onFailed: () => undefined,
        request: {
          title: "Standup",
          start: occurrenceA.start.toISOString(),
          end: occurrenceA.end.toISOString(),
          calendarId: "cal-1",
        },
        reminders: [10, 60],
      });
    });
    await settle();

    expect(mockServerReminders[SERIES_ID]).toEqual([10, 60]);
    expect(reminders).toEqual([10, 60]);
  });

  it.each([
    ["keeps the reminders it never showed", [5], false, [10, 60]],
    ["writes nothing while they still cannot be read", [5], true, [10, 60]],
    ["saves the ones chosen instead", [30], false, [30]],
  ])("%s when an event is saved", async (_name, reminders, unreadable, expected) => {
    mockServerReminders[SERIES_ID] = [10, 60];
    mockUnreadable = unreadable;
    let mutation: UpdateMutation | undefined;
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <Writer onMutation={(next) => { mutation = next; }} />
        </QueryClientProvider>,
      ),
    );
    await act(async () => {
      await mutation?.mutateAsync({
        event: occurrenceA,
        editScope: "all",
        fields: {} as EventFormFields,
        onFailed: () => undefined,
        request: {
          title: "Renamed",
          start: occurrenceA.start.toISOString(),
          end: occurrenceA.end.toISOString(),
          calendarId: "cal-1",
        },
        reminders,
        unreadReminders: [5],
      });
    });
    expect(mockServerReminders[SERIES_ID]).toEqual(expected);
  });

  it("waits for a change on its way instead of starting from the reminders it replaces", async () => {
    queryClient.setQueryData(QUERY_KEYS.eventNotifications(SERIES_ID), {
      data: { notifications: [{ notificationType: "email", minutesBefore: 10, isEnabled: true }] },
    });
    const states: string[] = [];
    function Reader() {
      const { reminders, isLoading } = useEventReminders(OCCURRENCE_B, null);
      useEffect(() => {
        states.push(isLoading ? "loading" : reminders.join());
      });
      return null;
    }
    let mutation: UpdateMutation | undefined;
    let release: () => void = () => undefined;
    mockSaving = new Promise((resolve) => {
      release = resolve;
    });
    const render = (reader: boolean) =>
      act(async () =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <Writer onMutation={(next) => { mutation = next; }} />
            {reader ? <Reader /> : null}
          </QueryClientProvider>,
        ),
      );
    await render(false);
    await act(async () =>
      mutation?.mutate({
        event: occurrenceA,
        editScope: "all",
        fields: {} as EventFormFields,
        onFailed: () => undefined,
        request: {
          title: "Standup",
          start: occurrenceA.start.toISOString(),
          end: occurrenceA.end.toISOString(),
          calendarId: "cal-1",
        },
        reminders: [30],
      }),
    );
    await render(true);
    await settle();
    expect(new Set(states)).toEqual(new Set(["loading"]));
    await act(async () => release());
    await settle();
    expect(states.at(-1)).toBe("30");
    expect(states).not.toContain("10");
  });
});
