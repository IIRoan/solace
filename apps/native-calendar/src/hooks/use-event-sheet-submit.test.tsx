/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CalendarEvent, RecurrenceEditScope } from "@workspace/calendar-core";
import type { ToastOptions } from "@workspace/native-core/providers/ToastProvider";
import { activateSessionData, suspendSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import type { EventFormSubmission } from "@/components/event/EventForm";
import type { EventSheetMode } from "@/components/event/EventSheet";
import type { EventFormFields } from "@/components/event/use-event-form-state";
import { useEventSheetSubmit } from "./use-event-sheet-submit";

const mockToast = jest.fn<void, [string, string?, ToastOptions?]>();
const mockApi = {
  createEvent: jest.fn<Promise<CalendarEvent>, [object, string]>(),
  updateEvent: jest.fn<Promise<CalendarEvent>, [string, object]>(),
  getEvent: jest.fn<Promise<CalendarEvent>, [string]>(),
  editRecurringEvent: jest.fn<Promise<CalendarEvent>, [string, { newEventId?: string }]>(),
  updateEventNotifications: jest.fn(),
};
const mockAlert = jest.fn<void, [string, string, { text: string; onPress: () => void }[]]>();
jest.mock("react-native", () => ({
  Alert: { alert: (...args: Parameters<typeof mockAlert>) => mockAlert(...args) },
}));
jest.mock("@workspace/native-core/lib/api", () => ({
  get calendarApiService() {
    return mockApi;
  },
}));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({
  useToast: () => ({ toast: mockToast }),
}));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "user-1", email: "owner@solace.test" } }),
}));
jest.mock("@workspace/native-core/hooks/use-recent-contacts", () => ({
  useRecentContacts: () => ({ recordUsage: () => undefined }),
}));
jest.mock("./use-reminder-title-encryptor", () => ({
  useReminderTitleEncryptor: () => async () => null,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const event = { id: "event-1", title: "Dentist", calendarId: "cal-1", userId: "user-1", start: new Date(0), end: new Date(1) } as CalendarEvent;
const submission: EventFormSubmission = {
  fields: { title: "Dentist" } as EventFormFields,
  request: { title: "Dentist", calendarId: "cal-1", start: "2099-03-02T08:00:00.000Z", end: "2099-03-02T09:00:00.000Z" },
  reminders: [10],
};
const onDismiss = jest.fn();
const onReopen = jest.fn<void, [EventSheetMode, () => void]>();
let root: Root;
let client: QueryClient;
let submit: ReturnType<typeof useEventSheetSubmit>;

function Probe({ mode, loaded, scope, ownRule = false }: { mode: EventSheetMode; loaded?: CalendarEvent; scope?: RecurrenceEditScope; ownRule?: boolean }) {
  const value = useEventSheetSubmit({
    mode,
    event: loaded,
    openedAt: 0,
    editScope: scope ?? (mode.type === "edit" ? mode.scope : undefined),
    ownRule,
    onDismiss,
    onReopen,
  });
  useEffect(() => {
    submit = value;
  });
  return null;
}

function open(mode: EventSheetMode, loaded = mode.type === "create" ? undefined : event, scope?: RecurrenceEditScope, ownRule?: boolean) {
  root = createRoot(document.createElement("div"));
  client = new QueryClient();
  act(() => root.render(<QueryClientProvider client={client}><Probe mode={mode} loaded={loaded} scope={scope} ownRule={ownRule} /></QueryClientProvider>));
}

beforeEach(() => {
  jest.resetAllMocks();
  activateSessionData("user-1");
});
afterEach(() => {
  act(() => root.unmount());
  suspendSessionData();
});

it("closes at once and offers a new event that was not saved back as it was typed, under the same id", async () => {
  mockApi.createEvent.mockRejectedValue(new Error("offline"));
  const onSaved = jest.fn();
  open({ type: "create", onSaved });
  await act(async () => {
    submit(submission);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  const [message, variant, options] = mockToast.mock.calls[0] ?? [];
  expect([message, variant, options?.duration, options?.action?.label]).toEqual(["Couldn't save “Dentist”", "error", null, "Open"]);
  options?.action?.onPress();
  const [mode, keepWaiting] = onReopen.mock.calls[0] ?? [];
  const firstId = mockApi.createEvent.mock.calls[0]?.[1];
  expect(mode).toEqual({ type: "create", onSaved, eventId: firstId, draft: { fields: submission.fields, error: "offline" } });

  // Keeping another half-typed form puts the offer back.
  keepWaiting?.();
  expect(mockToast).toHaveBeenCalledTimes(2);
});

it("counts a failed event as unsaved work until it is opened again or knowingly discarded", async () => {
  mockApi.createEvent.mockRejectedValue(new Error("offline"));
  open({ type: "create" });
  await act(async () => submit(submission));
  expect(client.isMutating()).toBe(1);

  mockToast.mock.calls[0]?.[2]?.onDismiss?.();
  const [title, , buttons] = mockAlert.mock.calls[0] ?? [];
  expect(title).toBe("Discard this event?");
  expect(client.isMutating()).toBe(1);
  await act(async () => buttons?.find(({ text }) => text === "Open Event")?.onPress());
  expect(onReopen).toHaveBeenCalledTimes(1);
  expect(client.isMutating()).toBe(0);

  // Another half-typed form is kept, so this one waits again.
  onReopen.mock.calls[0]?.[1]();
  expect(client.isMutating()).toBe(1);
  mockToast.mock.calls[1]?.[2]?.onDismiss?.();
  await act(async () => mockAlert.mock.calls[1]?.[2].find(({ text }) => text === "Discard")?.onPress());
  expect(onReopen).toHaveBeenCalledTimes(1);
  expect(client.isMutating()).toBe(0);
});

it("waits for an answer without a timer that restarts itself at once", async () => {
  mockApi.createEvent.mockRejectedValue(new Error("offline"));
  open({ type: "create" });
  const timers = jest.spyOn(globalThis, "setTimeout");
  await act(async () => {
    submit(submission);
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
  expect(client.isMutating()).toBe(1);
  expect(timers.mock.calls.filter(([, delay]) => !delay).length).toBeLessThan(10);
  timers.mockRestore();
});

it("offers an edit of a deleted event back as a new one, without the guests who were already invited", async () => {
  const gone = { statusCode: 404, code: "EVENT_NOT_FOUND", error: "Not Found", message: "Event not found or access denied" };
  mockApi.updateEvent.mockRejectedValue(gone);
  const old = { email: "old@example.com", role: "attendee" as const };
  const added = { email: "new@example.com", role: "attendee" as const, invite: true as const };
  open({ type: "edit", eventId: event.id });
  await act(async () => submit({ ...submission, fields: { ...submission.fields, participants: [old, added] } }));
  mockToast.mock.calls[0]?.[2]?.action?.onPress();
  const reopened = onReopen.mock.calls[0]?.[0];
  expect(reopened).toMatchObject({ type: "create", eventId: expect.stringMatching(/^[0-9a-f]{32}$/), draft: { fields: { title: "Dentist", participants: [added] } } });
  expect(reopened?.type === "create" && reopened.draft?.error).toBe("This event is no longer available. Save to add it as a new event, and invite its guests again.");
});

it("offers a deleted event of a list's date back under the id the date looks for", async () => {
  mockApi.updateEvent.mockRejectedValue({ statusCode: 404, code: "EVENT_NOT_FOUND", error: "Not Found", message: "Event not found or access denied" });
  const onSaved = jest.fn();
  open({ type: "edit", eventId: event.id, onSaved });
  await act(async () => submit({ ...submission, fields: { ...submission.fields, participants: [] } }));
  mockToast.mock.calls[0]?.[2]?.action?.onPress();
  expect(onReopen.mock.calls[0]?.[0]).toMatchObject({ type: "create", eventId: event.id, sharedId: true, onSaved, draft: { error: "This event is no longer available. Save to add it as a new event." } });
});

describe("one occurrence of a series", () => {
  const rule = { frequency: "weekly", interval: 1 } as NonNullable<EventFormFields["recurrenceRule"]>;
  const occurrence = { ...event, id: "series-1_2099-03-02T08:00:00.000Z", parentEventId: "series-1", isRecurringInstance: true } as CalendarEvent;
  const detached = { ...event, id: "child-1", parentEventId: "series-1", recurrence: null } as CalendarEvent;
  const repeating = { ...submission, fields: { ...submission.fields, recurrenceRule: rule }, request: { ...submission.request, recurrence: JSON.stringify(rule) } };
  const mode: EventSheetMode = { type: "edit", eventId: occurrence.id, scope: "this_only" };

  it("does not start to repeat when it is changed again before the first change gave it its own row", async () => {
    let answer: (saved: CalendarEvent) => void = () => undefined;
    mockApi.editRecurringEvent.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    mockApi.updateEvent.mockResolvedValue(detached);
    open(mode, occurrence);
    await act(async () => submit(repeating));
    await act(async () => submit(repeating));
    await act(async () => answer(detached));
    expect(mockApi.updateEvent).toHaveBeenCalledWith("child-1", expect.objectContaining({ title: "Dentist" }));
    expect(mockApi.updateEvent.mock.calls[0]?.[1]).not.toHaveProperty("recurrence");
  });

  it("does not start to repeat when it got its own row behind the open form", async () => {
    mockApi.updateEvent.mockResolvedValue(detached);
    open(mode, detached);
    await act(async () => submit(repeating));
    expect(mockApi.updateEvent.mock.calls[0]?.[0]).toBe("child-1");
    expect(mockApi.updateEvent.mock.calls[0]?.[1]).not.toHaveProperty("recurrence");
  });

  it("is offered back without the rule of its series, for by then it can have its own row", async () => {
    mockApi.editRecurringEvent.mockRejectedValue(new Error("offline"));
    open(mode, occurrence);
    await act(async () => submit(repeating));
    mockToast.mock.calls[0]?.[2]?.action?.onPress();
    expect(onReopen.mock.calls[0]?.[0]).toMatchObject({ eventId: occurrence.id, scope: "this_only", draft: { fields: { title: "Dentist", recurrenceRule: null } } });
  });

  it("is offered back with the rule when its series was never stored", async () => {
    let fail: (error: Error) => void = () => undefined;
    mockApi.createEvent.mockReturnValue(new Promise((_, reject) => { fail = reject; }));
    mockApi.editRecurringEvent.mockRejectedValue(new Error("offline"));
    open({ type: "create" });
    await act(async () => submit(repeating));
    const id = mockApi.createEvent.mock.calls[0]?.[1] ?? "";
    const series = { ...event, id, recurrence: JSON.stringify(rule) } as CalendarEvent;
    act(() => root.render(<QueryClientProvider client={client}><Probe mode={{ type: "edit", eventId: id, scope: "this_only" }} loaded={series} /></QueryClientProvider>));
    await act(async () => submit(repeating));
    await act(async () => {
      fail(new Error("offline"));
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    mockToast.mock.calls[1]?.[2]?.action?.onPress();
    expect(onReopen.mock.calls[0]?.[0]).toMatchObject({ type: "create", eventId: id, draft: { fields: { recurrenceRule: rule } } });
  });

  it("may be given its own repeat in a form opened on its own row, also when the sheet was opened before it had one", async () => {
    mockApi.updateEvent.mockResolvedValue(detached);
    open(mode, detached, undefined, true);
    await act(async () => submit(repeating));
    expect(mockApi.updateEvent).toHaveBeenCalledWith("child-1", expect.objectContaining({ recurrence: JSON.stringify(rule) }));
  });
});

it("offers a failed edit back with its scope and listeners", async () => {
  mockApi.updateEvent.mockRejectedValue(new Error("offline"));
  const listeners = { onSaved: jest.fn(), onDeleted: jest.fn() };
  open({ type: "edit", eventId: event.id, ...listeners });
  await act(async () => submit(submission));
  mockToast.mock.calls[0]?.[2]?.action?.onPress();
  expect(onReopen.mock.calls[0]?.[0]).toEqual({
    type: "edit",
    eventId: event.id,
    scope: undefined,
    ...listeners,
    draft: { fields: submission.fields, error: "offline" },
  });
});

it("keeps the form open when the event it edits is not loaded", async () => {
  root = createRoot(document.createElement("div"));
  act(() => root.render(<QueryClientProvider client={new QueryClient()}><Probe mode={{ type: "edit", eventId: "event-1" }} /></QueryClientProvider>));
  await act(async () => submit(submission));
  expect(mockToast).toHaveBeenCalledWith(expect.stringContaining("aren't saved yet"), "error");
  expect(onDismiss).not.toHaveBeenCalled();
  expect(mockApi.updateEvent).not.toHaveBeenCalled();
});

it("saves an occurrence again under the id its failed try proposed", async () => {
  const occurrence = { ...event, id: "series-1_1970-01-01T00:00:00.000Z", parentEventId: "series-1", isRecurringInstance: true };
  mockApi.getEvent.mockResolvedValue({ ...event, id: "series-1" });
  mockApi.editRecurringEvent.mockRejectedValue(new Error("offline"));
  open({ type: "edit", eventId: occurrence.id, scope: "this_only" }, occurrence);
  await act(async () => submit(submission));
  const proposed = mockApi.editRecurringEvent.mock.calls[0]?.[1].newEventId;
  expect(proposed).toMatch(/^[0-9a-f]{32}$/);

  mockToast.mock.calls[0]?.[2]?.action?.onPress();
  const reopened = onReopen.mock.calls[0]?.[0];
  if (!reopened) throw new Error("Nothing was offered back");
  act(() => root.unmount());
  open(reopened, occurrence);
  await act(async () => submit(submission));
  expect(mockApi.editRecurringEvent.mock.calls[1]?.[1].newEventId).toBe(proposed);

  // Another part of the series is another row, so it must not take the id the first try may have stored.
  act(() => root.unmount());
  open(reopened, occurrence, "this_and_future");
  await act(async () => submit(submission));
  expect(mockApi.editRecurringEvent.mock.calls[2]?.[1].newEventId).toMatch(/^[0-9a-f]{32}$/);
  expect(mockApi.editRecurringEvent.mock.calls[2]?.[1].newEventId).not.toBe(proposed);
});
