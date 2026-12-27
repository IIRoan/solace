/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CalendarEvent, CreateEventRequest, EventsResponse } from "@workspace/calendar-core";
import type { ToastOptions } from "@workspace/native-core/providers/ToastProvider";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { activateSessionData, suspendSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import type { EventFormFields } from "@/components/event/use-event-form-state";
import { SERIES_SAVING_NOTICE, currentEventId, hasPendingEventWrites } from "@/lib/pending-event-writes";
import { useMoveCalendarEvent } from "./use-move-calendar-event";
import { useSetDefaultCalendar } from "./use-calendar-settings";
import {
  useCreateEventMutation,
  useDeleteEventMutation,
  useRespondToInvitationMutation,
  useUpdateEventMutation,
} from "./use-event-sheet-mutations";

const mockToast = jest.fn<void, [string, string?, ToastOptions?]>();
const mockApi = {
  createEvent: jest.fn<Promise<CalendarEvent>, [object, string]>(),
  updateEvent: jest.fn<Promise<CalendarEvent>, [string, object]>(),
  getEvent: jest.fn<Promise<CalendarEvent>, [string]>(),
  editRecurringEvent: jest.fn<Promise<CalendarEvent>, [string, object]>(),
  deleteRecurringEvent: jest.fn<Promise<{ success: boolean }>, [string, string, string?, object?]>(),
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

const at = (hour: number, month = 3) => new Date(Date.UTC(2099, month - 1, 2, hour));
const event = {
  id: "event-1",
  title: "Dentist",
  calendarId: "cal-1",
  userId: "user-1",
  start: at(8),
  end: at(9),
} as CalendarEvent;
const occurrenceDate = at(8).toISOString();
const occurrence = {
  ...event,
  id: `series-1_${occurrenceDate}`,
  parentEventId: "series-1",
  isRecurringInstance: true,
} as CalendarEvent;

const onFailed = jest.fn<void, [string, "never-stored" | "deleted" | undefined]>();
const refusal = (statusCode: number, code: string, message: string) => Object.assign(new Error(message), { statusCode, code });
const editOf = (changes: Partial<CreateEventRequest>) => ({
  event,
  request: {
    title: event.title,
    calendarId: event.calendarId,
    start: at(8).toISOString(),
    end: at(9).toISOString(),
    ...changes,
  },
  reminders: [],
  fields: {} as EventFormFields,
  onFailed,
});

let root: Root;
let client: QueryClient;
let probe: ReturnType<typeof useProbe>;

function useProbe() {
  const context = {
    userEmail: undefined,
    encryptReminderTitle: async () => null,
    recordUsage: jest.fn(),
  };
  return {
    drag: useMoveCalendarEvent("UTC"),
    create: useCreateEventMutation({ ...context, userId: "user-1" }),
    update: useUpdateEventMutation(context),
    remove: useDeleteEventMutation(),
    respond: useRespondToInvitationMutation({ eventId: event.id, onDismiss: jest.fn() }),
    setDefault: useSetDefaultCalendar(jest.fn()),
  };
}

function Probe() {
  const value = useProbe();
  useEffect(() => {
    probe = value;
  });
  return null;
}

const ranges = [2, 3, 4].map((month) =>
  QUERY_KEYS.events(new Date(Date.UTC(2099, month, 1)).toISOString(), new Date(Date.UTC(2099, month + 1, 1)).toISOString()),
);
const invalidated = () => ranges.map((key) => client.getQueryState(key)?.isInvalidated);
const shown = (id = event.id) =>
  ranges.flatMap((key) => client.getQueryData<EventsResponse>(key)?.events ?? []).find((entry) => entry.id === id);
const show = (...events: CalendarEvent[]) =>
  ranges.forEach((key, index) => {
    client.setQueryData(key, { events: index === 0 ? events : [], calendars: [], categories: [] });
  });
const settle = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 60));
});

/** A server answer held back until the test gives it. */
function held<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const answer = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { answer, resolve, reject };
}

beforeEach(() => {
  jest.resetAllMocks();
  activateSessionData("user-1");
  client = new QueryClient();
  show(event);
  root = createRoot(document.createElement("div"));
  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    );
  });
});

afterEach(() => {
  act(() => root.unmount());
  client.clear();
  suspendSessionData();
});

describe("useDeleteEventMutation", () => {
  it("offers Undo for an event that went to the trash and restores it from the toast", async () => {
    mockApi.deleteEvent.mockResolvedValue({ success: true, message: "", trashId: "trash-1" });
    mockApi.restoreTrashedEvent.mockResolvedValue({ ...event });

    await act(async () => probe.remove.mutateAsync({ event }));
    const [message, variant, options] = mockToast.mock.calls.at(-1) ?? [];
    expect([message, variant, options?.action?.label]).toEqual(["Event moved to Trash", "success", "Undo"]);

    await act(async () => options?.action?.onPress());
    expect(mockApi.restoreTrashedEvent).toHaveBeenCalledWith("trash-1");
    expect(mockToast).toHaveBeenLastCalledWith("Event restored", "success");
  });

  it("only confirms a delete that left nothing to restore", async () => {
    mockApi.deleteEvent.mockResolvedValue({ success: true, message: "" });
    await act(async () => probe.remove.mutateAsync({ event }));
    expect(mockToast).toHaveBeenLastCalledWith("Event deleted");
  });

  it("tells whoever opened the event, like a list date, once it is deleted, and not when the delete fails", async () => {
    const onDeleted = jest.fn();
    mockApi.deleteEvent.mockRejectedValueOnce(new Error("offline"));
    await act(async () => probe.remove.mutateAsync({ event, onDeleted }).catch(() => undefined));
    expect(onDeleted).not.toHaveBeenCalled();
    expect(shown()).toEqual(event);

    mockApi.deleteEvent.mockResolvedValue({ success: true, message: "", trashId: "trash-1" });
    await act(async () => probe.remove.mutateAsync({ event, onDeleted }));
    expect(onDeleted).toHaveBeenCalledTimes(1);
    // The date's own sync would delete a restored event again.
    expect(mockToast).toHaveBeenLastCalledWith("Event moved to Trash");
  });
});

describe("useCreateEventMutation", () => {
  const draft = { ...editOf({ title: "New" }), eventId: "new-1" };

  it("shows the event at once and offers it back when it could not be stored", async () => {
    const server = held<CalendarEvent>();
    mockApi.createEvent.mockReturnValue(server.answer);
    await act(async () => probe.create.mutate(draft));
    const titles = () => client.getQueryData<EventsResponse>(ranges[0] ?? [])?.events.map(({ title }) => title);
    expect(titles()).toEqual(["New", "Dentist"]);

    await act(async () => server.reject(new Error("offline")));
    expect(titles()).toEqual(["Dentist"]);
    expect(onFailed).toHaveBeenCalledWith("offline", "never-stored");
  });

  it("says when an event was saved without its reminders", async () => {
    mockApi.createEvent.mockResolvedValue({ ...event, id: "new-1" });
    mockApi.updateEvent.mockResolvedValue(event);
    mockApi.updateEventNotifications.mockRejectedValue(new Error("offline"));
    await act(async () => probe.create.mutateAsync({ ...draft, reminders: [10] }));
    await act(async () => probe.update.mutateAsync({ ...editOf({}), reminders: [10] }));
    const warning = [expect.stringContaining("without its reminders"), "info"];
    expect(mockToast.mock.calls).toEqual([["Event created"], warning, ["Event updated"], warning]);
  });

  it("finishes an event an earlier try had stored when only its answer was lost", async () => {
    mockApi.createEvent.mockRejectedValueOnce(refusal(0, "", "offline")).mockRejectedValue(refusal(409, "CONFLICT", "Resource already exists"));
    mockApi.updateEvent.mockResolvedValue({ ...event, id: "new-1", title: "New" });
    const guest = { email: "guest@example.com", role: "attendee" as const };
    const write = { ...draft, request: { ...draft.request, participants: [guest] } };
    await act(async () => probe.create.mutateAsync(write).catch(() => undefined));
    expect(mockApi.updateEvent).not.toHaveBeenCalled();
    await act(async () => probe.create.mutateAsync(write));
    expect(mockApi.updateEvent).toHaveBeenCalledWith("new-1", { ...draft.request, participants: [{ ...guest, invite: true }] });
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(shown("new-1")?.title).toBe("New");
  });

  it("never writes over an event another device already made under a date's shared id", async () => {
    mockApi.createEvent.mockRejectedValue(refusal(409, "CONFLICT", "Resource already exists"));
    await act(async () => probe.create.mutateAsync({ ...draft, eventId: "date-1", sharedId: true }).catch(() => undefined));
    expect(mockApi.updateEvent).not.toHaveBeenCalled();
    expect(onFailed).toHaveBeenLastCalledWith(expect.stringContaining("Open the date in Lists"), "never-stored");
  });

  it("saves the second of two failed versions of a new event over the first", async () => {
    mockApi.createEvent.mockRejectedValueOnce(refusal(0, "", "offline")).mockResolvedValueOnce({ ...event, id: "new-1" });
    await act(async () => probe.create.mutateAsync(draft).catch(() => undefined));
    await act(async () => probe.create.mutateAsync(draft));
    mockApi.createEvent.mockRejectedValue(refusal(409, "CONFLICT", "Resource already exists"));
    mockApi.updateEvent.mockResolvedValue({ ...event, id: "new-1", title: "Newer" });
    await act(async () => probe.create.mutateAsync({ ...draft, request: { ...draft.request, title: "Newer" } }));
    expect(mockApi.updateEvent).toHaveBeenCalledWith("new-1", expect.objectContaining({ title: "Newer" }));
  });

  it("does not take another device's event for its own lost try when both know the id", async () => {
    mockApi.createEvent.mockRejectedValueOnce(refusal(0, "", "offline")).mockRejectedValue(refusal(409, "CONFLICT", "Resource already exists"));
    const write = { ...draft, eventId: "date-2", sharedId: true };
    await act(async () => probe.create.mutateAsync(write).catch(() => undefined));
    await act(async () => probe.create.mutateAsync(write).catch(() => undefined));
    expect(mockApi.updateEvent).not.toHaveBeenCalled();
    expect(onFailed).toHaveBeenLastCalledWith(expect.stringContaining("Open the date in Lists"), "never-stored");
  });

  it.each([
    ["not loaded", []],
    ["already loaded", [{ ...event, id: "date-3", title: "Theirs" }]],
  ])("sends no change made meanwhile to the event another device has under the id, %s", async (_, loaded) => {
    show(event, ...loaded);
    const server = held<CalendarEvent>();
    mockApi.createEvent.mockReturnValue(server.answer);
    await act(async () => probe.create.mutate({ ...draft, eventId: "date-3", sharedId: true }));
    const optimistic = shown("date-3");
    if (!optimistic) throw new Error("The new event is not on screen");
    await act(async () => {
      void probe.drag.moveEvent({ eventId: "date-3", start: at(14).toISOString(), end: at(15).toISOString(), resized: false });
      probe.update.mutate({ ...editOf({ title: "Later" }), event: optimistic });
      probe.remove.mutate({ event: optimistic });
    });
    await act(async () => server.reject(refusal(409, "CONFLICT", "Resource already exists")));
    await settle();
    expect(mockApi.updateEvent).not.toHaveBeenCalled();
    expect(mockApi.deleteEvent).not.toHaveBeenCalled();
    expect(onFailed.mock.calls.map(([, missing]) => missing)).toEqual(["never-stored", "never-stored"]);
    expect(hasPendingEventWrites()).toBe(false);

    // Once those settled, the event that is really there can be changed like any other.
    mockApi.updateEvent.mockResolvedValue({ ...event, id: "date-3" });
    await act(async () => probe.update.mutateAsync({ ...editOf({ title: "Later" }), event: { ...event, id: "date-3" } }));
    expect(mockApi.updateEvent).toHaveBeenCalledTimes(1);
  });
});

describe("changes made while an earlier one is still being saved", () => {
  const drop = (hour: number, eventId = event.id) => {
    void probe.drag.moveEvent({
      eventId,
      start: at(hour).toISOString(),
      end: at(hour + 1).toISOString(),
      resized: false,
    });
  };

  it("keeps the later place on screen when the earlier move fails, and goes back to the stored one when both do", async () => {
    const first = held<CalendarEvent>();
    const second = held<CalendarEvent>();
    mockApi.updateEvent.mockReturnValueOnce(first.answer).mockReturnValueOnce(second.answer);
    drop(10);
    await settle();
    drop(14);
    await settle();
    expect(shown()?.start).toEqual(at(14));

    await act(async () => first.reject(new Error("offline")));
    expect(shown()?.start).toEqual(at(14));
    expect(invalidated()).toEqual([false, false, false]);

    await settle();
    await act(async () => second.reject(new Error("offline")));
    expect(shown()?.start).toEqual(at(8));
    expect(invalidated()).toEqual([true, false, false]);
  });

  it("offers Undo to the last stored place when the move before the saved one failed", async () => {
    const first = held<CalendarEvent>();
    mockApi.updateEvent.mockReturnValueOnce(first.answer).mockImplementation(async (id, changes) => ({ ...event, id, ...changes }) as CalendarEvent);
    drop(10);
    await settle();
    drop(14);
    await settle();
    await act(async () => first.reject(new Error("offline")));
    await settle();
    const [message, , options] = mockToast.mock.calls.at(-1) ?? [];
    expect([message, options?.action?.label]).toEqual(["Event moved", "Undo"]);
    await act(async () => options?.action?.onPress());
    await settle();
    expect(mockApi.updateEvent).toHaveBeenLastCalledWith(event.id, expect.objectContaining({ start: at(8).toISOString(), end: at(9).toISOString() }));
  });

  it("goes back to the last stored place when only the later move fails", async () => {
    const first = held<CalendarEvent>();
    const second = held<CalendarEvent>();
    mockApi.updateEvent.mockReturnValueOnce(first.answer).mockReturnValueOnce(second.answer);
    drop(10);
    await settle();
    drop(14);
    await settle();
    await act(async () => first.resolve({ ...event, start: at(10), end: at(11) }));
    expect(shown()?.start).toEqual(at(14));

    await settle();
    await act(async () => second.reject(new Error("offline")));
    expect(shown()?.start).toEqual(at(10));
  });

  it("does not bring a deleted event back when the move before it fails", async () => {
    const move = held<CalendarEvent>();
    mockApi.updateEvent.mockReturnValue(move.answer);
    mockApi.deleteEvent.mockResolvedValue({ success: true, message: "" });
    drop(10);
    await settle();
    await act(async () => probe.remove.mutate({ event }));
    await act(async () => move.reject(new Error("offline")));
    expect(shown()).toBeUndefined();
    await settle();
    expect(shown()).toBeUndefined();
  });

  it("shows nothing of a change that settles after its account signed out", async () => {
    const server = held<CalendarEvent>();
    mockApi.updateEvent.mockReturnValue(server.answer);
    await act(async () => probe.update.mutate(editOf({ title: "Private" })));
    suspendSessionData();
    client.clear();
    activateSessionData("user-2");
    show();
    await act(async () => server.reject(new Error("offline")));
    expect(shown()).toBeUndefined();
    expect(mockToast).not.toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();
  });
});

describe("changes to an event whose identity an earlier one replaces", () => {
  const drop = async (eventId: string, hour: number, scope?: "this_only" | "this_and_future" | "all") => {
    await act(async () => {
      void probe.drag.moveEvent({ eventId, start: at(hour).toISOString(), end: at(hour + 1).toISOString(), resized: false });
    });
    if (scope) await act(async () => probe.drag.answerScope(scope));
    await settle();
  };
  const hourOf = (id: string) => shown(id) && new Date(shown(id)?.start ?? 0).getUTCHours();

  it("keeps a new event's own id, so moving it before it is stored changes the stored one", async () => {
    const create = held<CalendarEvent>();
    mockApi.createEvent.mockReturnValue(create.answer);
    mockApi.updateEvent.mockImplementation(async (id, changes) => ({ ...event, id, ...changes }) as CalendarEvent);
    await act(async () => probe.create.mutate({ ...editOf({ title: "New" }), eventId: "new-1" }));
    await drop("new-1", 15);
    expect(mockApi.updateEvent).not.toHaveBeenCalled();
    expect(hourOf("new-1")).toBe(15);

    await act(async () => create.resolve({ ...event, id: "new-1", title: "New" }));
    await settle();
    expect(mockApi.updateEvent).toHaveBeenCalledWith("new-1", expect.objectContaining({ start: at(15).toISOString() }));
    expect(hourOf("new-1")).toBe(15);
    expect(client.getQueryData<EventsResponse>(ranges[0] ?? [])?.events.map(({ id }) => id).sort()).toEqual(["event-1", "new-1"]);
  });

  it("says an edit has nothing to change once the create before it failed", async () => {
    const create = held<CalendarEvent>();
    mockApi.createEvent.mockReturnValue(create.answer);
    mockApi.updateEvent.mockRejectedValue(new Error("Event not found"));
    await act(async () => probe.create.mutate({ ...editOf({ title: "New" }), eventId: "new-1" }));
    const created = shown("new-1");
    if (!created) throw new Error("The new event is not on screen");
    await act(async () => probe.update.mutate({ ...editOf({ title: "Newer" }), event: created }));
    await act(async () => create.reject(new Error("offline")));
    await settle();
    expect(onFailed.mock.calls).toEqual([["offline", "never-stored"], ["Event not found", "never-stored"]]);
    expect(shown("new-1")).toBeUndefined();
  });

  it("sends a second change to one occurrence to the row the first one gave it", async () => {
    show(occurrence);
    const first = held<CalendarEvent>();
    mockApi.editRecurringEvent.mockReturnValue(first.answer);
    mockApi.updateEvent.mockImplementation(async (id, changes) => ({ ...event, id, parentEventId: "series-1", ...changes }) as CalendarEvent);
    await drop(occurrence.id, 10, "this_only");
    await drop(occurrence.id, 12, "this_only");
    await act(async () => first.resolve({ ...event, id: "child-1", parentEventId: "series-1", start: at(10), end: at(11) }));
    await settle();
    expect(mockApi.editRecurringEvent).toHaveBeenCalledTimes(1);
    expect(mockApi.updateEvent).toHaveBeenCalledWith("child-1", expect.objectContaining({ start: at(12).toISOString() }));
    expect(hourOf("child-1")).toBe(12);
    expect(shown(occurrence.id)).toBeUndefined();
    expect(currentEventId(client, occurrence.id)).toBe("child-1");
  });

  it("sends the answer to a prompt left open while the occurrence was saved to its new row", async () => {
    show(occurrence);
    const first = held<CalendarEvent>();
    mockApi.editRecurringEvent.mockReturnValue(first.answer);
    mockApi.updateEvent.mockResolvedValue({ ...event, id: "child-1", parentEventId: "series-1", start: at(12), end: at(13) });
    await drop(occurrence.id, 10, "this_only");
    await drop(occurrence.id, 12);
    await act(async () => first.resolve({ ...event, id: "child-1", parentEventId: "series-1", start: at(10), end: at(11) }));
    await settle();
    await act(async () => probe.drag.answerScope("this_only"));
    await settle();
    expect(mockApi.editRecurringEvent).toHaveBeenCalledTimes(1);
    expect(mockApi.updateEvent).toHaveBeenCalledWith("child-1", expect.anything());
  });

  it.each(["this_and_future", "all"] as const)("refuses another change to a series while %s is being saved", async (scope) => {
    const later = { ...occurrence, id: `series-1_${at(9).toISOString()}`, start: at(9), end: at(10) };
    show(occurrence, later);
    const first = held<CalendarEvent>();
    mockApi.getEvent.mockResolvedValue({ ...event, id: "series-1" });
    mockApi.editRecurringEvent.mockReturnValue(first.answer);
    await drop(occurrence.id, 10, scope);
    await drop(later.id, 12, "this_only");
    expect(mockToast).toHaveBeenLastCalledWith(SERIES_SAVING_NOTICE, "error");
    expect(hourOf(later.id)).toBe(9);

    const saved = scope === "all" ? "series-1" : "series-2";
    await act(async () => first.resolve({ ...event, id: saved, recurrence: "weekly", start: at(10), end: at(11) }));
    await settle();
    expect(mockApi.editRecurringEvent).toHaveBeenCalledTimes(1);
    // The tapped occurrence is followed to where the reread series lists it.
    expect(currentEventId(client, occurrence.id)).toBe(scope === "all" ? `series-1_${at(10).toISOString()}` : "series-2");

    // Once the series was read again, the other occurrence is either gone or free to move.
    show();
    await drop(later.id, 12);
    expect(mockApi.editRecurringEvent).toHaveBeenCalledTimes(1);
    show(later);
    mockApi.editRecurringEvent.mockResolvedValue({ ...event, id: "child-1", parentEventId: "series-1" });
    await drop(later.id, 12, "this_only");
    expect(mockApi.editRecurringEvent).toHaveBeenCalledTimes(2);
  });

  it("lets an occurrence go by its old id again once its series is moved back", async () => {
    const weekdays = (hour: number) => [0, 1].map((offset) => {
      const start = new Date(at(hour).getTime() + offset * 86_400_000);
      return { ...occurrence, id: `series-1_${start.toISOString()}`, start, end: new Date(start.getTime() + 3_600_000) };
    });
    const [tuesday, wednesday] = weekdays(8);
    const [, wednesdayMoved] = weekdays(9);
    if (!tuesday || !wednesday || !wednesdayMoved) throw new Error("No occurrences");
    mockApi.getEvent.mockResolvedValue({ ...event, id: "series-1" });
    mockApi.editRecurringEvent.mockResolvedValue({ ...event, id: "series-1", recurrence: "daily" });
    show(tuesday, wednesday);
    await drop(tuesday.id, 9, "all");
    show(...weekdays(9));
    expect(currentEventId(client, tuesday.id)).toBe(`series-1_${at(9).toISOString()}`);
    await drop(wednesdayMoved.id, 8, "all");
    show(...weekdays(8));
    expect(currentEventId(client, tuesday.id)).toBe(tuesday.id);

    mockApi.editRecurringEvent.mockClear();
    await drop(tuesday.id, 12, "this_only");
    expect(mockApi.editRecurringEvent).toHaveBeenCalledWith("series-1", expect.objectContaining({ occurrenceDate: tuesday.start.toISOString() }));
  });

  it("changes the row a series' first occurrence moved to, and the series itself for a change to all", async () => {
    const first = { ...event, id: "series-1", recurrence: "weekly" };
    show(first);
    mockApi.getEvent.mockResolvedValue(first);
    mockApi.editRecurringEvent.mockResolvedValue({ ...event, id: "child-1", parentEventId: "series-1", start: at(10), end: at(11) });
    mockApi.updateEvent.mockResolvedValue({ ...event, id: "child-1", parentEventId: "series-1" });
    await drop(first.id, 10, "this_only");
    const edit = (editScope: "this_only" | "all") =>
      act(async () => probe.update.mutateAsync({ ...editOf({ title: "Retro" }), event: first, editScope }));
    await edit("this_only");
    expect(mockApi.editRecurringEvent).toHaveBeenCalledTimes(1);
    expect(mockApi.updateEvent).toHaveBeenCalledWith("child-1", expect.objectContaining({ title: "Retro" }));
    await edit("all");
    expect(mockApi.editRecurringEvent).toHaveBeenLastCalledWith("series-1", expect.objectContaining({ editScope: "all" }));
  });

  it("says when the event an edit was made to is gone, but not for a part of a series", async () => {
    mockApi.updateEvent.mockRejectedValue(refusal(404, "EVENT_NOT_FOUND", "Event not found or access denied"));
    await act(async () => probe.update.mutateAsync(editOf({ title: "Late" })).catch(() => undefined));
    expect(onFailed).toHaveBeenLastCalledWith("Event not found or access denied", "deleted");

    show(occurrence);
    mockApi.editRecurringEvent.mockRejectedValue(refusal(404, "EVENT_NOT_FOUND", "Event not found or access denied"));
    await act(async () => probe.update.mutateAsync({ ...editOf({ title: "Late" }), event: occurrence, editScope: "this_only" }).catch(() => undefined));
    expect(onFailed).toHaveBeenLastCalledWith("Event not found or access denied", undefined);
  });

  it("leaves no copy of the old occurrence when only the second of two changes to it fails", async () => {
    show(occurrence);
    const first = held<CalendarEvent>();
    const second = held<CalendarEvent>();
    mockApi.editRecurringEvent.mockReturnValue(first.answer);
    mockApi.updateEvent.mockReturnValue(second.answer);
    await drop(occurrence.id, 10, "this_only");
    await drop(occurrence.id, 12, "this_only");
    await act(async () => first.resolve({ ...event, id: "child-1", parentEventId: "series-1", start: at(10), end: at(11) }));
    await settle();
    await act(async () => second.reject(new Error("offline")));
    expect(hourOf("child-1")).toBe(10);
    expect(shown(occurrence.id)).toBeUndefined();
  });

  it("offers a stored event back as an edit when two changes to it fail and no range holds it", async () => {
    show();
    client.setQueryData(QUERY_KEYS.eventDetail(event.id), event);
    mockApi.updateEvent.mockRejectedValue(new Error("offline"));
    await act(async () => {
      probe.update.mutate(editOf({ title: "One" }));
      probe.update.mutate(editOf({ title: "Two" }));
    });
    await settle();
    expect(onFailed.mock.calls).toEqual([["offline", undefined], ["offline", undefined]]);
  });

  it("leaves a later change alone when an older Undo is tapped", async () => {
    mockApi.updateEvent.mockImplementation(async (id, changes) => ({ ...event, id, ...changes }) as CalendarEvent);
    await drop(event.id, 10);
    const undoFirst = mockToast.mock.calls.at(-1)?.[2]?.action?.onPress;
    await drop(event.id, 14);
    await act(async () => undoFirst?.());
    await settle();
    expect(mockApi.updateEvent).toHaveBeenCalledTimes(2);
    expect(hourOf(event.id)).toBe(14);
    expect(mockToast).toHaveBeenLastCalledWith(expect.stringContaining("changed again"), "error");
  });

  it("shows a move in the open event's details and reads them again for every event written", async () => {
    const other = { ...event, id: "event-2" };
    show(event, other);
    const detail = QUERY_KEYS.eventDetail(event.id);
    client.setQueryData(detail, event);
    const first = held<CalendarEvent>();
    const second = held<CalendarEvent>();
    mockApi.updateEvent.mockReturnValueOnce(first.answer).mockReturnValueOnce(second.answer);
    await drop(event.id, 10);
    expect(client.getQueryData<CalendarEvent>(detail)?.start).toEqual(at(10));
    await drop(other.id, 12);
    await act(async () => first.resolve({ ...event, start: at(10), end: at(11) }));
    expect(client.getQueryState(detail)?.isInvalidated).toBe(false);
    await settle();
    await act(async () => second.resolve({ ...other, start: at(12), end: at(13) }));
    await settle();
    expect(client.getQueryState(detail)?.isInvalidated).toBe(true);
  });

  it("reads the details of a series' own rows again once it is split, because they can belong to the new half", async () => {
    show(occurrence);
    const details = ["detached-1", "detached-2", "series-1"].map((id) => QUERY_KEYS.eventDetail(id));
    const [later, split, series] = [
      { ...event, id: "detached-1", parentEventId: "series-1" },
      { ...event, id: "detached-2", parentEventId: "series-1", recurrence: null },
      { ...event, id: "series-1", recurrence: "weekly", recurrenceExceptions: [{ exceptionDate: at(8).toISOString(), modifiedEventId: "detached-2", type: "modified" }] } as CalendarEvent,
    ];
    const outdated = () => details.map((key) => client.getQueryState(key)?.isInvalidated);
    const half = { ...event, id: "half-1", recurrence: "weekly" };
    mockApi.getEvent.mockResolvedValue(series);
    mockApi.editRecurringEvent.mockResolvedValue(half);
    for (const opened of [occurrence, split]) {
      details.forEach((key, index) => client.setQueryData(key, [later, split, series][index]));
      expect(outdated()).toEqual([false, false, false]);
      await act(async () => probe.update.mutateAsync({ ...editOf({}), event: opened, editScope: "this_and_future", newEventId: "half-1" }));
      await settle();
      expect(outdated()).toEqual([true, true, true]);
    }
  });

  it("leaves the next account nothing to wait for", async () => {
    mockApi.updateEvent.mockReturnValue(held<CalendarEvent>().answer);
    await drop(event.id, 10);
    await drop(event.id, 12);
    expect(hasPendingEventWrites()).toBe(true);
    suspendSessionData();
    client.clear();
    activateSessionData("user-2");
    expect(hasPendingEventWrites()).toBe(false);
  });
});

describe("useMoveCalendarEvent", () => {
  const target = { start: at(10).toISOString(), end: at(11).toISOString() };

  it("puts a moved event back from the toast", async () => {
    mockApi.updateEvent.mockImplementation(async (id, changes) => ({ ...event, id, ...changes }) as CalendarEvent);
    await act(async () => probe.drag.moveEvent({ eventId: event.id, ...target, resized: false }));
    await settle();
    const [message, , options] = mockToast.mock.calls.at(-1) ?? [];
    expect([message, options?.action?.label]).toEqual(["Event moved", "Undo"]);

    await act(async () => options?.action?.onPress());
    expect(mockApi.updateEvent).toHaveBeenLastCalledWith(event.id, {
      start: at(8).toISOString(),
      end: at(9).toISOString(),
      timezone: "UTC",
    });
    expect(mockToast.mock.calls.at(-1)).toEqual(["Event moved back", "success", undefined]);
    expect(new Date(shown()?.start ?? 0)).toEqual(at(8));
  });

  it("says a resize was put back, or could not be saved, in its own words", async () => {
    mockApi.updateEvent.mockResolvedValueOnce({ ...event, start: at(8), end: at(11) }).mockResolvedValueOnce(event);
    const longer = { eventId: event.id, start: at(8).toISOString(), end: at(11).toISOString(), resized: true };
    await act(async () => probe.drag.moveEvent(longer));
    await settle();
    await act(async () => mockToast.mock.calls.at(-1)?.[2]?.action?.onPress());
    expect(mockToast.mock.calls.map(([message]) => message)).toEqual(["Event resized", "Event length restored"]);

    mockApi.updateEvent.mockRejectedValueOnce({});
    await act(async () => probe.drag.moveEvent(longer));
    await settle();
    expect(mockToast.mock.calls.at(-1)).toEqual(["Failed to resize event", "error"]);
  });

  it("asks which occurrences a repeating event moves and leaves it alone when told none", async () => {
    show(occurrence);
    const asked = probe.drag.moveEvent({ eventId: occurrence.id, ...target, resized: false });
    await settle();
    expect(probe.drag.asking).toBe(true);
    await act(async () => {
      probe.drag.answerScope(null);
      await asked;
    });
    expect(probe.drag.asking).toBe(false);
    expect(mockApi.editRecurringEvent).not.toHaveBeenCalled();
    expect(shown(occurrence.id)?.start).toEqual(at(8));
  });

  it("moves only the chosen occurrence, then gives it back to its series on Undo", async () => {
    const updatedAt = at(7);
    const detached = { ...occurrence, id: "detached-1", isRecurringInstance: false, start: at(10), end: at(11), updatedAt };
    show(occurrence);
    mockApi.editRecurringEvent.mockResolvedValue(detached);
    mockApi.deleteRecurringEvent.mockResolvedValue({ success: true });
    void probe.drag.moveEvent({ eventId: occurrence.id, ...target, resized: false });
    await settle();
    await act(async () => probe.drag.answerScope("this_only"));
    await settle();
    expect(mockApi.editRecurringEvent).toHaveBeenCalledWith("series-1", {
      editScope: "this_only",
      occurrenceDate,
      updates: target,
    });
    expect(shown(occurrence.id)).toBeUndefined();
    expect(shown("detached-1")?.start).toEqual(at(10));

    await act(async () => mockToast.mock.calls.at(-1)?.[2]?.action?.onPress());
    expect(mockApi.deleteRecurringEvent).toHaveBeenLastCalledWith("series-1", "this_only", occurrenceDate, {
      detachedEventId: "detached-1",
      expectedUpdatedAt: updatedAt.toISOString(),
    });
    expect(mockApi.updateEvent).not.toHaveBeenCalled();
    expect(shown("detached-1")).toBeUndefined();
    expect(shown(occurrence.id)?.start).toEqual(at(8));
  });

  it("offers no Undo for a series split in two, and never rejects when the save fails", async () => {
    show(occurrence);
    mockApi.getEvent.mockResolvedValue({ ...event, id: "series-1" });
    mockApi.editRecurringEvent.mockResolvedValueOnce({ ...occurrence, id: "series-2" });
    void probe.drag.moveEvent({ eventId: occurrence.id, ...target, resized: true });
    await settle();
    await act(async () => probe.drag.answerScope("this_and_future"));
    await settle();
    expect(mockToast).toHaveBeenLastCalledWith("Event resized", "success", undefined);

    show(occurrence);
    const warnings = [{ code: "guests_not_emailed", message: "Guests weren't emailed." }];
    mockApi.editRecurringEvent.mockResolvedValueOnce({ ...occurrence, id: "series-3", warnings } as CalendarEvent);
    void probe.drag.moveEvent({ eventId: occurrence.id, ...target, resized: false });
    await settle();
    await act(async () => probe.drag.answerScope("this_and_future"));
    await settle();
    expect(mockToast).toHaveBeenLastCalledWith("Guests weren't emailed.", "info");

    show(event);
    mockApi.updateEvent.mockRejectedValue(new Error("offline"));
    await act(async () => {
      await expect(probe.drag.moveEvent({ eventId: event.id, ...target, resized: false })).resolves.toBeUndefined();
    });
    await settle();
    expect(mockToast).toHaveBeenLastCalledWith("offline", "error");
    expect(shown()?.start).toEqual(at(8));
  });
});

describe("event range invalidation", () => {
  it.each(["drag", "edit"])("refreshes both months after a cross-month %s", async (action) => {
    const start = at(8, 4).toISOString();
    const end = at(9, 4).toISOString();
    mockApi.updateEvent.mockResolvedValue({ ...event, start: new Date(start), end: new Date(end) });
    await act(async () => {
      if (action === "drag") await probe.drag.moveEvent({ eventId: event.id, start, end, resized: false });
      else await probe.update.mutateAsync(editOf({ start, end }));
    });
    await settle();
    expect(invalidated()).toEqual([true, true, false]);
  });

  it("refreshes just the invitation month after an RSVP", async () => {
    mockApi.respondToInvitation.mockResolvedValue(event);
    await act(async () => { await probe.respond.mutateAsync("accepted"); });
    expect(invalidated()).toEqual([true, false, false]);
  });

  it("refreshes all ranges for a recurring invitation", async () => {
    mockApi.respondToInvitation.mockResolvedValue({ ...event, recurrence: "weekly" });
    await act(async () => { await probe.respond.mutateAsync("accepted"); });
    expect(invalidated()).toEqual([true, true, true]);
  });

  it("refreshes just the original month after deletion", async () => {
    mockApi.deleteEvent.mockResolvedValue({ success: true, message: "" });
    await act(async () => { await probe.remove.mutateAsync({ event }); });
    expect(invalidated()).toEqual([true, false, false]);
  });

  it("keeps all ranges fresh when changing the default calendar", async () => {
    await act(async () => { await probe.setDefault.mutateAsync("cal-2"); });
    expect(invalidated()).toEqual([false, false, false]);
  });
});
