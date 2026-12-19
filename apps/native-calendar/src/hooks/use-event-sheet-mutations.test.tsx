/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CalendarEvent } from "@workspace/calendar-core";
import type { ToastOptions } from "@workspace/native-core/providers/ToastProvider";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { useMoveCalendarEvent } from "./use-calendar-screen-queries";
import { useSetDefaultCalendar } from "./use-calendar-settings";
import { useRespondToInvitationMutation, useUpdateEventMutation, useDeleteEventMutation } from "./use-event-sheet-mutations";

const mockToast = jest.fn<void, [string, string?, ToastOptions?]>();
const mockDeleted = jest.fn<void, []>();
const mockApi = {
  updateEvent: jest.fn<Promise<CalendarEvent>, [string, object]>(),
  updateCalendar: jest.fn(),
  updateEventNotifications: jest.fn(),
  respondToInvitation: jest.fn<Promise<CalendarEvent>, [string, string]>(),
  deleteEvent: jest.fn<Promise<{ success: boolean; message: string; trashId?: string }>, [string]>(),
  restoreTrashedEvent: jest.fn<Promise<CalendarEvent>, [string]>(),
};

jest.mock("@workspace/native-core/lib/api", () => ({
  get calendarApiService() {
    return mockApi;
  },
}));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({
  useToast: () => ({ toast: mockToast }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const event = {
  id: "event-1",
  title: "Dentist",
  calendarId: "cal-1",
  userId: "user-1",
  start: new Date("2099-03-02T08:00:00.000Z"),
  end: new Date("2099-03-02T09:00:00.000Z"),
} as CalendarEvent;

let root: Root;
let client: QueryClient;
let move: ReturnType<typeof useMoveCalendarEvent>;
let update: ReturnType<typeof useUpdateEventMutation>;
let respond: ReturnType<typeof useRespondToInvitationMutation>;
let setDefault: ReturnType<typeof useSetDefaultCalendar>;
let remove: ReturnType<typeof useDeleteEventMutation>;

function Probe({ onReady }: { onReady: (value: typeof remove) => void }) {
  const drag = useMoveCalendarEvent("UTC");
  const save = useUpdateEventMutation({
    event,
    userEmail: undefined,
    editScope: undefined,
    encryptReminderTitle: async () => null,
    onServerErrors: jest.fn(),
    recordUsage: jest.fn(),
    onDismiss: jest.fn(),
  });
  const reply = useRespondToInvitationMutation({ eventId: event.id, onDismiss: jest.fn() });
  const changeDefault = useSetDefaultCalendar(jest.fn());
  useEffect(() => {
    move = drag;
    update = save;
    respond = reply;
    setDefault = changeDefault;
  });
  const value = useDeleteEventMutation({ event, onDismiss: () => {}, onDeleted: mockDeleted });
  useEffect(() => onReady(value));
  return null;
}

beforeEach(() => {
  jest.clearAllMocks();
  client = new QueryClient();
  root = createRoot(document.createElement("div"));
  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <Probe
          onReady={(value) => {
            remove = value;
          }}
        />
      </QueryClientProvider>,
    );
  });
});

afterEach(() => act(() => root.unmount()));

describe("useDeleteEventMutation", () => {
  it("offers Undo for an event that went to the trash and restores it from the toast", async () => {
    mockApi.deleteEvent.mockResolvedValue({ success: true, message: "", trashId: "trash-1" });
    mockApi.restoreTrashedEvent.mockResolvedValue({ ...event });

    await act(async () => remove.mutateAsync({}));
    const [message, variant, options] = mockToast.mock.calls.at(-1) ?? [];
    expect([message, variant, options?.action?.label]).toEqual(["Event moved to Trash", "success", "Undo"]);

    await act(async () => options?.action?.onPress());
    expect(mockApi.restoreTrashedEvent).toHaveBeenCalledWith("trash-1");
    expect(mockToast).toHaveBeenLastCalledWith("Event restored", "success");
  });

  it("only confirms a delete that left nothing to restore", async () => {
    mockApi.deleteEvent.mockResolvedValue({ success: true, message: "" });

    await act(async () => remove.mutateAsync({}));

    expect(mockToast).toHaveBeenLastCalledWith("Event deleted");
  });

  it("tells whoever opened the event, like a list date, once it is deleted, and not when the delete fails", async () => {
    mockApi.deleteEvent.mockRejectedValueOnce(new Error("offline"));
    await act(async () => remove.mutateAsync({}).catch(() => undefined));
    expect(mockDeleted).not.toHaveBeenCalled();

    mockApi.deleteEvent.mockResolvedValue({ success: true, message: "" });
    await act(async () => remove.mutateAsync({}));
    expect(mockDeleted).toHaveBeenCalledTimes(1);
  });
});

describe("event range invalidation", () => {
  const ranges = [2, 3, 4].map((month) =>
    QUERY_KEYS.events(new Date(Date.UTC(2099, month, 1)).toISOString(), new Date(Date.UTC(2099, month + 1, 1)).toISOString()),
  );
  const invalidated = () => ranges.map((key) => client.getQueryState(key)?.isInvalidated);
  beforeEach(() => {
    ranges.forEach((key, index) => {
      client.setQueryData(key, { events: index === 0 ? [event] : [], calendars: [], categories: [] });
    });
  });

  it.each(["drag", "edit"])("refreshes both months after a cross-month %s", async (action) => {
    const start = "2099-04-04T08:00:00.000Z";
    const end = "2099-04-04T09:00:00.000Z";
    mockApi.updateEvent.mockResolvedValue({ ...event, start: new Date(start), end: new Date(end) });
    await act(async () => {
      if (action === "drag") await move.mutateAsync({ eventId: event.id, start, end });
      else await update.mutateAsync({ request: { title: event.title, calendarId: event.calendarId, start, end }, reminders: [] });
    });
    expect(invalidated()).toEqual([true, true, false]);
  });

  it("refreshes just the invitation month after an RSVP", async () => {
    mockApi.respondToInvitation.mockResolvedValue(event);
    await act(async () => { await respond.mutateAsync("accepted"); });
    expect(invalidated()).toEqual([true, false, false]);
  });

  it("refreshes all ranges for a recurring invitation", async () => {
    mockApi.respondToInvitation.mockResolvedValue({ ...event, recurrence: "weekly" });
    await act(async () => { await respond.mutateAsync("accepted"); });
    expect(invalidated()).toEqual([true, true, true]);
  });

  it("refreshes just the original month after deletion", async () => {
    mockApi.deleteEvent.mockResolvedValue({ success: true, message: "" });
    await act(async () => { await remove.mutateAsync({}); });
    expect(invalidated()).toEqual([true, false, false]);
  });

  it("keeps all ranges fresh when changing the default calendar", async () => {
    await act(async () => { await setDefault.mutateAsync("cal-2"); });
    expect(invalidated()).toEqual([false, false, false]);
  });
});
