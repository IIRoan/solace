/** @jest-environment jsdom */

import React, { act, type ReactNode, type Ref } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CalendarEvent, RecurrenceEditScope } from "@workspace/calendar-core";
import { nativeLightTheme as mockTheme } from "@workspace/design-tokens";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { activateSessionData, suspendSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import {
  SERIES_CHANGED_NOTICE,
  SERIES_SAVING_NOTICE,
  beginEventWrite,
  editedEventOutcome,
  settleEventWrite,
} from "@/lib/pending-event-writes";
import type { EventFormHandle, EventFormSubmission } from "./EventForm";
import type { EventFormFields } from "./use-event-form-state";
import { EventSheet, type EventSheetMode } from "./EventSheet";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mockApi = {
  getCalendars: jest.fn(),
  getUserSettings: jest.fn(),
  getEvents: jest.fn(),
  getEvent: jest.fn<Promise<CalendarEvent>, [string]>(),
  getEventNotifications: jest.fn(),
  updateEvent: jest.fn<Promise<CalendarEvent>, [string, object]>(),
  updateEventNotifications: jest.fn(),
  editRecurringEvent: jest.fn<Promise<CalendarEvent>, [string, object]>(),
  deleteEvent: jest.fn<Promise<{ success: boolean }>, [string]>(),
  deleteRecurringEvent: jest.fn<Promise<{ success: boolean }>, [string, string, string?]>(),
};
type AlertButton = { text: string; onPress?: () => void };
const mockToast = jest.fn<void, [string, string?]>();
const mockAlert = jest.fn<void, [string, string | undefined, AlertButton[]]>();

jest.mock("@workspace/native-core/lib/api", () => ({
  get calendarApiService() {
    return mockApi;
  },
}));
jest.mock("react-native", () => ({
  Alert: { alert: (...args: Parameters<typeof mockAlert>) => mockAlert(...args) },
  Keyboard: { dismiss: () => undefined },
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({ useTheme: () => ({ theme: mockTheme }) }));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: mockToast }) }));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "user-1", email: "owner@solace.test" } }),
}));
jest.mock("@workspace/native-core/hooks/use-user-time-format", () => ({ useUserTimeFormat: () => "24h" }));
jest.mock("@workspace/native-core/hooks/use-recent-contacts", () => ({
  useRecentContacts: () => ({ recordUsage: () => undefined }),
}));
jest.mock("@workspace/native-core/components/BottomSheet", () => ({
  BottomSheet: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
jest.mock("@workspace/native-core/components/ui/loading", () => ({ CenteredLoader: () => <i>loading</i> }));
jest.mock("@workspace/native-core/components/ui/LoadError", () => ({
  LoadError: ({ title, onRetry }: { title: string; onRetry: () => void }) => <button name="retry" onClick={onRetry}>{title}</button>,
}));
jest.mock("@/hooks/use-event-ics-export", () => ({ useEventIcsExport: () => ({}) }));
jest.mock("@/hooks/use-categories", () => ({ useCategories: () => ({ data: [] }) }));
jest.mock("@/hooks/use-reminder-title-encryptor", () => ({ useReminderTitleEncryptor: () => async () => null }));
jest.mock("./EventDetailsView", () => ({
  EventDetailsView: ({ event }: { event: CalendarEvent }) => <p>{`details ${event.id}`}</p>,
}));
jest.mock("./RecurringScopeModal", () => ({
  RecurringScopeModal: ({ onSelect }: { onSelect: (scope: string) => void }) => (
    <button name="this-only" onClick={() => onSelect("this_only")} />
  ),
}));
jest.mock("./EventSheetHeader", () => ({
  EventSheetHeader: ({ onEdit, onSave, onDelete }: { onEdit: () => void; onSave: () => void; onDelete: () => void }) => (
    <header>
      <button name="edit" onClick={onEdit} />
      <button name="save" onClick={onSave} />
      <button name="delete" onClick={onDelete} />
    </header>
  ),
}));
jest.mock("./EventSheetForm", () => ({
  EventSheetForm: ({
    ref,
    serverErrors,
    onSubmit,
  }: {
    ref: Ref<Partial<EventFormHandle>>;
    serverErrors: string[];
    onSubmit: (submission: EventFormSubmission) => void;
  }) => {
    const { useImperativeHandle, useState } = jest.requireActual<typeof React>("react");
    const [typed, setTyped] = useState("");
    useImperativeHandle(ref, () => ({
      isDirty: () => false,
      submit: () => onSubmit({ fields: {} as EventFormFields, request: mockRequest, reminders: [] }),
    }));
    return (
      <form>
        {`form:${typed}|${serverErrors.join()}`}
        <button name="type" type="button" onClick={() => setTyped("what I typed")} />
      </form>
    );
  },
}));

const at = (day: number, hour: number) => new Date(Date.UTC(2099, 2, day, hour));
const mockRequest = { title: "Retro", calendarId: "cal-1", start: at(10, 12).toISOString(), end: at(10, 13).toISOString() };
const series = {
  id: "series-1",
  title: "Standup",
  calendarId: "cal-1",
  userId: "user-1",
  recurrence: '{"frequency":"weekly","interval":1}',
  start: at(3, 8),
  end: at(3, 9),
} as CalendarEvent;
const occurrenceOn = (day: number, hour = 8): CalendarEvent => ({
  ...series,
  id: `series-1_${at(day, hour).toISOString()}`,
  parentEventId: "series-1",
  isRecurringInstance: true,
  start: at(day, hour),
  end: at(day, hour + 1),
});
const tapped = occurrenceOn(10);
const other = occurrenceOn(17);
const child = { ...tapped, id: "child-1", isRecurringInstance: false, recurrence: null, start: at(10, 10), end: at(10, 11) } as CalendarEvent;
const range = QUERY_KEYS.events(at(1, 0).toISOString(), at(31, 0).toISOString());

let client: QueryClient;
let container: HTMLElement;
let root: Root;

const wait = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 20));
});
const open = async (mode: EventSheetMode) => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <EventSheet visible mode={mode} presentKey={1} onDismiss={jest.fn()} onDuplicate={jest.fn()} onReopen={jest.fn()} />
      </QueryClientProvider>,
    ),
  );
  await wait();
};
const press = async (name: string) => {
  await act(async () => container.querySelector<HTMLButtonElement>(`[name=${name}]`)?.click());
  await wait();
};
const confirmDelete = () =>
  act(async () => mockAlert.mock.calls.at(-1)?.[2].find(({ text }) => text === "Delete")?.onPress?.());

/** An earlier change to the tapped occurrence, still on its way until `finish`. */
function earlierChange(scope: RecurrenceEditScope, saved: CalendarEvent) {
  const write = beginEventWrite(client, tapped, scope);
  return async () => {
    const times = { start: at(10, 10).toISOString(), end: at(10, 11).toISOString() };
    await act(async () => {
      settleEventWrite(client, write, editedEventOutcome(write, scope, saved, times));
      // The range on screen is read again right away.
      client.setQueryData(range, { events: scope === "all" ? [occurrenceOn(11), occurrenceOn(18)] : [saved, other] });
    });
    await wait();
  };
}

beforeEach(() => {
  jest.resetAllMocks();
  activateSessionData("user-1");
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  client.setQueryData(range, { events: [tapped, other] });
  client.setQueryData(QUERY_KEYS.calendars(), []);
  client.setQueryData(QUERY_KEYS.settings(), { timezone: "UTC" });
  mockApi.getEvent.mockImplementation(async (id) => (id === child.id ? child : series));
  mockApi.getEventNotifications.mockResolvedValue({ data: { notifications: [] } });
  mockApi.updateEvent.mockResolvedValue(child);
  mockApi.editRecurringEvent.mockResolvedValue(child);
  mockApi.deleteEvent.mockResolvedValue({ success: true });
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  suspendSessionData();
});

it("keeps what was typed when an earlier change gives the occurrence its own row, and saves to that row", async () => {
  client.setQueryData(QUERY_KEYS.eventNotifications("series-1"), { data: { notifications: [] } });
  const finish = earlierChange("this_only", child);
  await open({ type: "edit", eventId: tapped.id, scope: "this_only" });
  await press("type");
  await finish();
  expect(container.querySelector("form")?.textContent).toBe("form:what I typed|");

  await press("save");
  expect(mockApi.editRecurringEvent).not.toHaveBeenCalled();
  expect(mockApi.updateEvent).toHaveBeenCalledWith("child-1", mockRequest);
});

it("keeps what was typed when an earlier change splits the series at the occurrence", async () => {
  client.setQueryData(QUERY_KEYS.eventNotifications("series-1"), { data: { notifications: [] } });
  const half = { ...series, id: "series-2", start: at(10, 10), end: at(10, 11) };
  mockApi.getEvent.mockResolvedValue(half);
  const finish = earlierChange("this_and_future", half);
  await open({ type: "edit", eventId: tapped.id, scope: "this_only" });
  await press("type");
  await finish();
  expect(container.querySelector("form")?.textContent).toBe("form:what I typed|");
  await press("save");
  expect(mockApi.editRecurringEvent).toHaveBeenCalledWith(
    "series-2",
    expect.objectContaining({ editScope: "this_only", occurrenceDate: at(10, 10).toISOString() }),
  );
});

it("deletes the row an earlier change gave the occurrence", async () => {
  const finish = earlierChange("this_only", child);
  await open({ type: "view", eventId: tapped.id });
  await finish();
  await press("delete");
  await press("this-only");
  await confirmDelete();
  await wait();
  expect(mockApi.deleteRecurringEvent).not.toHaveBeenCalled();
  expect(mockApi.deleteEvent).toHaveBeenCalledWith("child-1");
});

it("keeps the form, and saves it, when the event's details cannot be loaded", async () => {
  client.setQueryData(QUERY_KEYS.eventNotifications("series-1"), { data: { notifications: [] } });
  let fail: (error: Error) => void = () => undefined;
  mockApi.getEvent.mockReturnValue(new Promise((_, reject) => { fail = reject; }));
  await open({ type: "edit", eventId: tapped.id, scope: "this_only" });
  await press("type");
  await act(async () => fail(new Error("offline")));
  await wait();
  expect(container.querySelector("form")?.textContent).toBe("form:what I typed|");
  await press("save");
  expect(mockApi.editRecurringEvent).toHaveBeenCalledWith(
    "series-1",
    expect.objectContaining({ occurrenceDate: tapped.start.toISOString() }),
  );
});

it.each(["save", "delete"])("refuses to %s an occurrence while its series is being changed", async (action) => {
  const finish = earlierChange("all", series);
  await open(action === "save" ? { type: "edit", eventId: other.id, scope: "this_only" } : { type: "view", eventId: other.id });
  // The form waits for the change, so it never starts from times the series no longer has.
  if (action === "save") expect(container.textContent).toBe("loading");
  if (action === "delete") {
    await press("delete");
    await press("this-only");
    await confirmDelete();
    expect(mockToast).toHaveBeenLastCalledWith(SERIES_SAVING_NOTICE, "error");
  }
  await finish();
  await press(action);
  if (action === "delete") {
    await press("this-only");
    await confirmDelete();
  }
  expect(mockToast).toHaveBeenLastCalledWith(SERIES_CHANGED_NOTICE, "error");
  expect(mockApi.editRecurringEvent).not.toHaveBeenCalled();
  expect(mockApi.deleteRecurringEvent).not.toHaveBeenCalled();
});

it("opens no form on an occurrence whose series changed under it, until it is opened again", async () => {
  const finish = earlierChange("all", series);
  await open({ type: "view", eventId: other.id });
  await press("edit");
  await press("this-only");
  expect(container.textContent).toBe(`details ${other.id}`);
  expect(mockToast).toHaveBeenLastCalledWith(SERIES_SAVING_NOTICE, "error");
  await finish();
  await press("edit");
  await press("this-only");
  expect(container.textContent).toBe(`details ${other.id}`);
  expect(mockToast).toHaveBeenLastCalledWith(SERIES_CHANGED_NOTICE, "error");

  await wait();
  await open({ type: "view", eventId: occurrenceOn(18).id });
  await press("edit");
  await press("this-only");
  expect(container.querySelector("form")?.textContent).toBe("form:|");
});
