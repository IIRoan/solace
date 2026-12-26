/** @jest-environment jsdom */

import React, { act, type ReactNode, type Ref } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CalendarEvent } from "@workspace/calendar-core";
import { nativeLightTheme as mockTheme } from "@workspace/design-tokens";
import type { EventFormHandle } from "./EventForm";
import type { EventFormFields } from "./use-event-form-state";
import { EventSheet, type EventSheetMode } from "./EventSheet";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let mockEvent: CalendarEvent | undefined;
let mockLoading = false;
const mockAlert = jest.fn<void, [string, undefined, { text: string; onPress?: () => void }[]]>();

const mockRefetch = jest.fn(async () => undefined);
const mockDelete = jest.fn();
jest.mock("react-native", () => ({
  Alert: { alert: (...args: Parameters<typeof mockAlert>) => mockAlert(...args) },
  Keyboard: { dismiss: () => undefined },
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({ useTheme: () => ({ theme: mockTheme }) }));
jest.mock("@workspace/native-core/hooks/use-user-time-format", () => ({ useUserTimeFormat: () => "24h" }));
jest.mock("@workspace/native-core/components/BottomSheet", () => ({
  BottomSheet: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
jest.mock("@workspace/native-core/components/ui/loading", () => ({ CenteredLoader: () => null }));
jest.mock("@workspace/native-core/components/ui/LoadError", () => ({
  LoadError: ({ title, onRetry }: { title: string; onRetry: () => void }) => <button name="retry" onClick={onRetry}>{title}</button>,
}));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock("@/hooks/use-event-duplicate", () => ({ useEventDuplicate: () => null }));
jest.mock("@/hooks/use-event-ics-export", () => ({ useEventIcsExport: () => ({}) }));
jest.mock("@/hooks/use-event-sheet-data", () => ({
  useEventSheetData: (mode: EventSheetMode | null) => ({
    isCreate: mode?.type === "create",
    event: mockEvent,
    refetchEvent: mockRefetch,
    reminders: [],
    timezone: "UTC",
    isLoading: mockLoading,
  }),
}));
jest.mock("@/hooks/use-event-sheet-mutations", () => ({
  useDeleteEventMutation: () => ({ mutate: mockDelete }),
  useRespondToInvitationMutation: () => ({ mutate: jest.fn(), isPending: false }),
}));
jest.mock("@/hooks/use-event-sheet-submit", () => ({
  useEventSheetSubmit: ({ onDismiss }: { onDismiss: () => void }) => onDismiss,
}));
jest.mock("./EventDetailsView", () => ({ EventDetailsView: () => <p>details</p> }));
jest.mock("./RecurringScopeModal", () => ({
  RecurringScopeModal: ({ onSelect }: { onSelect: (scope: string) => void }) => (
    <>
      <button name="this_only" onClick={() => onSelect("this_only")} />
      <button name="all" onClick={() => onSelect("all")} />
    </>
  ),
}));
jest.mock("./EventSheetHeader", () => ({
  EventSheetHeader: ({
    editing,
    isPending,
    onCancel,
    onDelete,
    onEdit,
    onSave,
  }: {
    editing: boolean;
    isPending: boolean;
    onCancel: () => void;
    onDelete: () => void;
    onEdit: () => void;
    onSave: () => void;
  }) => (
    <header data-editing={editing} data-pending={isPending}>
      <button name="save" onClick={onSave} />
      <button name="cancel" onClick={onCancel} />
      <button name="delete" onClick={onDelete} />
      <button name="edit" onClick={onEdit} />
    </header>
  ),
}));
jest.mock("./EventSheetForm", () => ({
  EventSheetForm: ({
    ref,
    draft,
    serverErrors,
    onSubmit,
  }: {
    ref: Ref<Partial<EventFormHandle>>;
    draft?: EventFormFields;
    serverErrors: string[];
    onSubmit: () => void;
  }) => {
    jest
      .requireActual<typeof React>("react")
      .useImperativeHandle(ref, () => ({ isDirty: () => !!draft, submit: onSubmit }), [draft, onSubmit]);
    return <form>{`${draft?.title ?? "saved title"} | ${serverErrors.join()}`}</form>;
  },
}));

const event = { id: "event-1", title: "Dentist", calendarId: "cal-1", userId: "user-1", start: new Date(0), end: new Date(1) } as CalendarEvent;
const draft = { fields: { title: "Dentist at ten" } as EventFormFields, error: "offline" };
const client = new QueryClient();
let container: HTMLElement;
let root: Root;

function open(mode: EventSheetMode) {
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <EventSheet visible mode={mode} onDismiss={jest.fn()} onDuplicate={jest.fn()} onReopen={jest.fn()} />
      </QueryClientProvider>,
    ),
  );
}
const press = (name: string) => act(() => container.querySelector<HTMLButtonElement>(`[name=${name}]`)?.click());

beforeEach(() => {
  jest.resetAllMocks();
  mockEvent = event;
  mockLoading = false;
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));

it("continues from what a failed save left and says why it failed", () => {
  open({ type: "edit", eventId: event.id, draft });
  expect(container.querySelector("form")?.textContent).toBe("Dentist at ten | offline");
});

it("does not bring back changes that were discarded", () => {
  open({ type: "edit", eventId: event.id, draft });
  press("cancel");
  const discard = mockAlert.mock.calls[0]?.[2].find(({ text }) => text === "Discard Changes");
  act(() => discard?.onPress?.());
  expect(container.textContent).toBe("details");
  press("edit");
  expect(container.querySelector("form")?.textContent).toBe("saved title | ");
});

it.each([
  ["this_only", undefined],
  ["all", expect.any(Function)],
])("tells a list date when its event went, and not when one occurrence did (%s)", (scope, onDeleted) => {
  mockEvent = { ...event, recurrence: "FREQ=WEEKLY" };
  open({ type: "edit", eventId: event.id, onDeleted: jest.fn() });
  press("delete");
  press(scope);
  act(() => mockAlert.mock.calls[0]?.[2].find(({ text }) => text === "Delete")?.onPress?.());
  expect(mockDelete).toHaveBeenCalledWith({ event: mockEvent, scope, onDeleted });
});

it("offers to load an event again, and no form to type into, when it did not load", () => {
  mockEvent = undefined;
  open({ type: "edit", eventId: event.id });
  expect(container.querySelector("form")).toBeNull();
  expect(container.querySelector("header")?.dataset.editing).toBe("false");
  expect(container.textContent).toContain("Couldn't load this event");
  press("retry");
  expect(mockRefetch).toHaveBeenCalledTimes(1);
});

it("keeps the form on screen when its event goes away", () => {
  const mode: EventSheetMode = { type: "edit", eventId: event.id };
  open(mode);
  mockEvent = undefined;
  open(mode);
  expect(container.querySelector("form")).not.toBeNull();
});

it.each([
  ["when only its details were shown", []],
  ["after an earlier edit was cancelled", ["edit", "cancel"]],
])("waits for what the form starts from, %s", (_, before) => {
  const mode: EventSheetMode = { type: "view", eventId: event.id };
  open(mode);
  before.forEach(press);
  mockLoading = true;
  open(mode);
  press("edit");
  expect(container.querySelector("form")).toBeNull();
});

it("cannot be saved a second time while it closes", () => {
  open({ type: "edit", eventId: event.id });
  expect(container.querySelector("header")?.dataset.pending).toBe("false");
  press("save");
  expect(container.querySelector("header")?.dataset.pending).toBe("true");
});
