/** @jest-environment jsdom */

import React, { act, useEffect, useMemo, type ReactNode, type Ref } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CalendarEvent, CreateEventRequest, RecurrenceEditScope } from "@workspace/calendar-core";
import { nativeLightTheme as mockTheme } from "@workspace/design-tokens";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { activateSessionData, suspendSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import { useCalendarScreenEvents } from "@/hooks/use-calendar-screen-queries";
import { useMoveCalendarEvent } from "@/hooks/use-move-calendar-event";
import { eventsRangeQueryOptions } from "@/lib/calendar-query-options";
import { readCachedEventsForRange } from "@/lib/optimistic-events";
import { SERIES_CHANGED_NOTICE, SERIES_SAVING_NOTICE } from "@/lib/pending-event-writes";
import type { EventFormHandle, EventFormSubmission } from "./EventForm";
import { EventSheet, type EventSheetMode } from "./EventSheet";
import type { EventFormFields } from "./use-event-form-state";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type ToastOptions = { action?: { label: string; onPress: () => void } };
type AlertButton = { text: string; onPress?: () => void };
type Times = { title?: string; start?: string; end?: string };
type SeriesEdit = {
  editScope: RecurrenceEditScope;
  occurrenceDate?: string;
  updates: Times;
  newEventId?: string;
  detachedEventId?: string;
  expectedUpdatedAt?: string;
};

const mockToast = jest.fn<void, [string, string?, ToastOptions?]>();
const mockAlert = jest.fn<void, [string, string | undefined, AlertButton[]]>();
const mockServer = {
  getEvents: jest.fn(),
  getEvent: jest.fn(),
  getCalendars: jest.fn(async () => []),
  getUserSettings: jest.fn(async () => ({ timezone: "UTC" })),
  getEventNotifications: jest.fn(async () => ({ data: { notifications: [] } })),
  updateEventNotifications: jest.fn(async () => ({})),
  updateEvent: jest.fn(),
  deleteEvent: jest.fn(),
  editRecurringEvent: jest.fn(),
  deleteRecurringEvent: jest.fn(),
};
let mockTyped = "Typed";
let reactErrors: jest.SpyInstance;

jest.mock("@workspace/native-core/lib/api", () => ({
  get calendarApiService() {
    return mockServer;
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
  BottomSheet: ({ visible, children }: { visible: boolean; children: ReactNode }) => (
    <div>{visible ? children : "closed"}</div>
  ),
}));
jest.mock("@workspace/native-core/components/ui/loading", () => ({ CenteredLoader: () => <i>loading</i> }));
jest.mock("@workspace/native-core/components/ui/LoadError", () => ({
  LoadError: ({ title, onRetry }: { title: string; onRetry: () => void }) => <button name="retry" onClick={onRetry}>{title}</button>,
}));
jest.mock("@/hooks/use-event-ics-export", () => ({ useEventIcsExport: () => ({}) }));
jest.mock("@/hooks/use-categories", () => ({ useCategories: () => ({ data: [] }) }));
jest.mock("@/hooks/use-reminder-title-encryptor", () => ({ useReminderTitleEncryptor: () => async () => null }));
jest.mock("./EventDetailsView", () => ({
  EventDetailsView: ({ event }: { event: CalendarEvent }) => (
    <p>{`details ${event.title} ${new Date(event.start).toISOString().slice(8, 13)}`}</p>
  ),
}));
jest.mock("./RecurringScopeModal", () => ({
  RecurringScopeModal: ({ onSelect }: { onSelect: (scope: string) => void }) => (
    <>
      <button name="this-only" onClick={() => onSelect("this_only")} />
      <button name="all" onClick={() => onSelect("all")} />
    </>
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
    event,
    draft,
    serverErrors,
    onSubmit,
  }: {
    ref: Ref<Partial<EventFormHandle>>;
    event?: CalendarEvent;
    draft?: EventFormFields;
    serverErrors: string[];
    onSubmit: (submission: EventFormSubmission) => void;
  }) => {
    const { useImperativeHandle, useState } = jest.requireActual<typeof React>("react");
    // Seeded once, like the real form.
    const [seed] = useState(() => ({
      title: draft?.title ?? event?.title ?? "",
      start: draft?.start ?? new Date(event?.start ?? 0).toISOString(),
      end: draft?.end ?? new Date(event?.end ?? 0).toISOString(),
    }));
    const [title, setTitle] = useState(seed.title);
    const [recurrenceRule, setRule] = useState(() => (draft ? draft.recurrenceRule : JSON.parse(event?.recurrence ?? "null")));
    useImperativeHandle(ref, () => ({
      isDirty: () => title !== seed.title,
      submit: () =>
        onSubmit({
          fields: { ...seed, title, recurrenceRule } as EventFormFields,
          request: {
            title,
            calendarId: "cal-1",
            timezone: "UTC",
            start: seed.start,
            end: seed.end,
            recurrence: recurrenceRule ? JSON.stringify(recurrenceRule) : null,
          } as CreateEventRequest,
          reminders: [],
        }),
    }));
    return (
      <form>
        {`form ${title} ${seed.start.slice(8, 13)} [${serverErrors.join()}]`}
        <button name="type" type="button" onClick={() => setTitle(mockTyped)} />
        <button name="repeat" type="button" onClick={() => setRule({ frequency: "monthly", interval: 1 })} />
      </form>
    );
  },
}));

const DAY_MS = 86_400_000;
const at = (day: number, hour = 8) => new Date(Date.UTC(2099, 2, day, hour));
const iso = (date: Date | string) => new Date(date).toISOString();
const occurrence = (day: number, hour = 8) => `series_${iso(at(day, hour))}`;

/** A row as the API keeps it: a series lists its occurrences except on the days of its exceptions. */
type Row = CalendarEvent & { excludedDays: string[]; until?: number; exceptionDate?: string };

let rows: Row[];
let everyDays: number;
let nextRow: number;
let version = +new Date("2099-03-01T00:00:00.000Z");
let sent: unknown[][];
let offline: Set<string>;
let held: Set<string>;
let waiting: { name: string; answer: () => void; fail: () => void }[];

const CHANGED_AGAIN = "This event was changed again, so this can't be undone.";
const refuseChanged = (entry: Row, expected: string | undefined) => {
  if (expected && iso(entry.updatedAt) !== expected) throw Object.assign(new Error(CHANGED_AGAIN), { statusCode: 409 });
};

const day = (date: Date | string) => iso(date).slice(0, 10);
const row = (id: string): Row => {
  const found = rows.find((entry) => entry.id === id);
  if (!found) throw Object.assign(new Error("Event not found"), { statusCode: 404 });
  return found;
};

function list(from: Date, to: Date): CalendarEvent[] {
  return rows.flatMap((entry) => {
    const shown = (start: Date) => start < to && +start + 3_600_000 > +from;
    if (!entry.recurrence) return shown(new Date(entry.start)) ? [{ ...entry }] : [];
    const exceptions = rows.flatMap(({ parentEventId, exceptionDate }) =>
      parentEventId === entry.id && exceptionDate ? [day(exceptionDate)] : [],
    );
    const gone = new Set([...entry.excludedDays, ...exceptions]);
    const events: CalendarEvent[] = [];
    const first = +new Date(entry.start);
    for (let time = first; time < +to && time < (entry.until ?? Infinity); time += everyDays * DAY_MS) {
      const start = new Date(time);
      if (gone.has(day(start)) || !shown(start)) continue;
      events.push(
        // The first occurrence is listed under the row's own id.
        time === first
          ? { ...entry }
          : {
              ...entry,
              id: `${entry.id}_${iso(start)}`,
              parentEventId: entry.id,
              isRecurringInstance: true,
              start,
              end: new Date(time + 3_600_000),
            },
      );
    }
    return events;
  });
}

function change(entry: Row, { start, end, ...updates }: Times): Row {
  version += 1;
  return Object.assign(entry, updates, { updatedAt: new Date(version) }, start && { start: new Date(start) }, end && { end: new Date(end) });
}

/** Lets a request through at once, holds it until the test answers it, or fails it. */
async function answerFor(name: string): Promise<void> {
  if (offline.has(name)) throw new Error("offline");
  if (!held.has(name)) return;
  await new Promise<void>((answer, reject) => {
    waiting.push({ name, answer, fail: () => reject(new Error("offline")) });
  });
}

function startServer() {
  mockServer.getEvents.mockImplementation(async (from: Date, to: Date) => {
    await answerFor("list");
    return { events: list(new Date(from), new Date(to)), calendars: [], categories: [] };
  });
  mockServer.getEvent.mockImplementation(async (id: string) => {
    await answerFor("detail");
    const found = row(id.split("_")[0] ?? id);
    const recurrenceExceptions = rows.flatMap(({ id: modifiedEventId, parentEventId, exceptionDate }) =>
      parentEventId === found.id && exceptionDate ? [{ exceptionDate, modifiedEventId, type: "modified" }] : [],
    );
    return { ...found, recurrenceExceptions };
  });
  mockServer.updateEvent.mockImplementation(async (id: string, updates: Times) => {
    sent.push(["update", id, updates.title, updates.start?.slice(8, 13)]);
    await answerFor("write");
    return { ...change(row(id), updates) };
  });
  mockServer.deleteEvent.mockImplementation(async (id: string) => {
    sent.push(["delete", id]);
    const { parentEventId, exceptionDate } = row(id);
    // Its day stays an exception of the series.
    if (parentEventId && exceptionDate) row(parentEventId).excludedDays.push(day(exceptionDate));
    rows = rows.filter((entry) => entry.id !== id);
    return { success: true };
  });
  mockServer.deleteRecurringEvent.mockImplementation(
    async (id: string, scope: string, date: string, detached?: { detachedEventId: string; expectedUpdatedAt: string }) => {
      sent.push(["delete", scope, date.slice(8, 13), ...(detached ? [detached.detachedEventId] : [])]);
      await answerFor("write");
      if (detached) {
        refuseChanged(row(detached.detachedEventId), detached.expectedUpdatedAt);
        rows = rows.filter((entry) => entry.id !== detached.detachedEventId);
      } else {
        row(id).excludedDays.push(day(date));
      }
      return { success: true };
    },
  );
  mockServer.editRecurringEvent.mockImplementation(
    async (id: string, { editScope, occurrenceDate = "", updates, newEventId, detachedEventId, expectedUpdatedAt }: SeriesEdit) => {
      sent.push([editScope, occurrenceDate.slice(8, 13), updates.title, updates.start?.slice(8, 13)]);
      await answerFor("write");
      const series = row(id);
      refuseChanged(series, expectedUpdatedAt);
      if (editScope === "all") return { ...change(series, updates) };
      const alone = editScope === "this_only";
      if (alone && rows.some((entry) => entry.parentEventId === id && entry.exceptionDate === occurrenceDate)) {
        throw Object.assign(new Error("Resource already exists"), { statusCode: 409 });
      }
      if (!alone) series.until = +new Date(occurrenceDate);
      rows = rows.filter((entry) => entry.id !== detachedEventId);
      nextRow += 1;
      const child = change(
        {
          ...series,
          ...(alone
            ? { recurrence: null, parentEventId: id, exceptionDate: occurrenceDate }
            : { until: undefined }),
          id: newEventId ?? `row-${nextRow}`,
          excludedDays: [],
          start: new Date(occurrenceDate),
          end: new Date(+new Date(occurrenceDate) + 3_600_000),
        },
        updates,
      );
      rows.push(child);
      return { ...child };
    },
  );
}

const WEEKS = { start: at(8, 0), end: at(23, 0) };
const NEXT_WEEKS = { start: at(15, 0), end: at(30, 0) };
const MONTH = eventsRangeQueryOptions(at(1, 0), at(32, 0));
let client: QueryClient;
let root: Root;
let container: HTMLDivElement;
let screen: { moves: ReturnType<typeof useMoveCalendarEvent>; events: CalendarEvent[]; refetch: () => Promise<unknown> };
let showSheet: (mode: EventSheetMode) => void;
let closeSheet: () => void;
let showPage: (page: typeof WEEKS) => void;

function CalendarWithSheet() {
  const [page, setPage] = React.useState(WEEKS);
  const seed = useMemo(() => readCachedEventsForRange(client, page.start, page.end), [page]);
  const query = useCalendarScreenEvents({ page, ...page, enabled: true, seed });
  const moves = useMoveCalendarEvent("UTC");
  const [sheet, setSheet] = React.useState<{ visible: boolean; mode: EventSheetMode | null; key: number }>({
    visible: false,
    mode: null,
    key: 0,
  });
  useEffect(() => {
    screen = { moves, events: query.data?.events ?? [], refetch: query.refetch };
    showPage = (next) => setPage(next);
    closeSheet = () => setSheet((current) => ({ ...current, visible: false }));
    showSheet = (mode) => setSheet(({ key }) => ({ visible: true, mode, key: key + 1 }));
  });
  return (
    <EventSheet
      visible={sheet.visible}
      mode={sheet.mode}
      presentKey={sheet.key}
      onDismiss={() => setSheet((current) => ({ ...current, visible: false }))}
      onDuplicate={() => undefined}
      onReopen={(mode) => showSheet(mode)}
    />
  );
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
const sheetText = () => container.textContent;
const swipeTo = async (page: typeof WEEKS) => {
  await act(async () => showPage(page));
  await settle();
};
/** What every swipe does with a month that is no longer up to date. */
const readMonthAgain = () => act(async () => client.prefetchQuery({ ...MONTH, staleTime: 120_000 }));
const describeEvents = (events: CalendarEvent[]) =>
  events.map(({ id, start, title }) => `${iso(start).slice(8, 13)} ${title} ${id}`).sort();
const onScreen = () => describeEvents(screen.events);
const onServer = () => describeEvents(list(WEEKS.start, WEEKS.end));
const timesOnScreen = () => onScreen().map((event) => event.slice(0, 5));

const open = async (mode: EventSheetMode) => {
  await act(async () => showSheet(mode));
  await settle();
};
const rename = async (eventId: string, scope: "this-only" | "all", title: string) => {
  mockTyped = title;
  await open({ type: "view", eventId });
  await press("edit", scope, "type", "save");
  mockTyped = "Typed";
};
const press = async (...names: string[]) => {
  for (const name of names) {
    await act(async () => container.querySelector<HTMLButtonElement>(`[name=${name}]`)?.click());
    await settle();
  }
};
const drop = async (eventId: string, start: Date) => {
  await act(async () => {
    // repo-rules-allow async-promise-handling: moveEvent never rejects, and it waits for the prompt answered next.
    void screen.moves.moveEvent({ eventId, start: iso(start), end: iso(new Date(+start + 3_600_000)), resized: false });
  });
  await settle();
};
const choose = async (scope: RecurrenceEditScope) => {
  await act(async () => screen.moves.answerScope(scope));
  await settle();
};
const move = async (eventId: string, start: Date, scope?: RecurrenceEditScope) => {
  await drop(eventId, start);
  if (scope) await choose(scope);
};
/** Ends the newest request of that kind. */
const answer = async (name: string, how: "answer" | "fail" = "answer") => {
  const index = waiting.map((request) => request.name).lastIndexOf(name);
  const [request] = waiting.splice(index, 1);
  if (index < 0 || !request) throw new Error(`No ${name} request is waiting.`);
  await act(async () => request[how]());
  await settle();
};
const pressToast = async (label: string, which = -1) => {
  const offers = mockToast.mock.calls.filter(([, , options]) => options?.action?.label === label);
  await act(async () => offers.at(which)?.[2]?.action?.onPress());
  await settle();
};
const confirm = async (label: string) => {
  await act(async () => mockAlert.mock.calls.at(-1)?.[2].find(({ text }) => text === label)?.onPress?.());
  await settle();
};
const lastToast = () => mockToast.mock.calls.at(-1)?.[0];

const baseRow = (id: string, title: string, start: Date): Row => ({
  id,
  title,
  start,
  end: new Date(+start + 3_600_000),
  calendarId: "cal-1",
  userId: "user-1",
  timezone: "UTC",
  allDay: false,
  description: null,
  location: null,
  color: null,
  categoryId: null,
  reminder: null,
  recurrence: null,
  parentEventId: null,
  isRecurringInstance: false,
  createdAt: at(1),
  updatedAt: at(1),
  excludedDays: [],
});

/** A repeating Standup and a single Review; the whole month is loaded beside the visible weeks, as the app prefetches it. */
async function showCalendar(frequency: "daily" | "weekly", first = at(3)) {
  everyDays = frequency === "daily" ? 1 : 7;
  rows = [
    { ...baseRow("series", "Standup", first), recurrence: JSON.stringify({ frequency, interval: 1 }) },
    baseRow("review", "Review", at(12, 14)),
  ];
  await client.prefetchQuery(MONTH);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <CalendarWithSheet />
      </QueryClientProvider>,
    ),
  );
  await settle();
}

/** A change to the 17th alone that could not be sent, waiting in its toast with what was typed. */
async function failedDraftOfThe17th() {
  await open({ type: "view", eventId: occurrence(17) });
  await press("edit", "this-only", "type");
  offline.add("write");
  await press("save");
  offline.clear();
  sent = [];
}

beforeEach(() => {
  jest.clearAllMocks();
  mockTyped = "Typed";
  nextRow = 0;
  sent = [];
  offline = new Set();
  held = new Set();
  waiting = [];
  startServer();
  activateSessionData("user-1");
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  client.setQueryData(QUERY_KEYS.settings(), { timezone: "UTC" });
  client.setQueryData(QUERY_KEYS.calendars(), []);
  reactErrors = jest.spyOn(console, "error");
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  client.clear();
  suspendSessionData();
  expect(reactErrors).not.toHaveBeenCalled();
  reactErrors.mockRestore();
});

describe("after a series moved to another day", () => {
  it("does not move another occurrence whose prompt was still open", async () => {
    await showCalendar("weekly");
    held.add("write");
    await move(occurrence(10), at(11), "all");
    await drop(occurrence(17), at(17, 12));
    await answer("write");
    sent = [];
    await choose("this_only");

    expect(sent).toEqual([]);
    expect(lastToast()).toBe("This event changed in the meantime. Try again.");
    expect(timesOnScreen()).toEqual(["11T08", "12T14", "18T08"]);
  });

  it.each([
    ["still holds it", async () => undefined],
    ["was read again", readMonthAgain],
    ["is gone from memory", async () => client.removeQueries({ queryKey: MONTH.queryKey })],
  ])("refuses an older draft of an occurrence that is gone, and keeps its text, when the month %s", async (_, then) => {
    await showCalendar("weekly");
    await failedDraftOfThe17th();
    await move(occurrence(10), at(11), "all");
    await then();
    sent = [];
    await pressToast("Open");
    await press("save");

    expect(sheetText()).toContain("form Typed 17T08");
    expect(lastToast()).toBe(SERIES_CHANGED_NOTICE);
    expect(sent).toEqual([]);
  });

  it("neither edits nor moves an occurrence still shown on its old day because the calendar could not be read again", async () => {
    await showCalendar("weekly");
    held.add("write");
    await move(occurrence(10), at(11), "all");
    offline.add("list");
    await answer("write");
    held.clear();
    sent = [];
    expect(timesOnScreen()).toEqual(["11T08", "12T14", "17T08"]);

    await open({ type: "view", eventId: occurrence(17) });
    await press("edit", "this-only");
    expect(sheetText()).toContain("details Standup 17T08");
    expect(lastToast()).toBe(SERIES_CHANGED_NOTICE);
    await move(occurrence(17), at(17, 12), "this_only");
    expect(sent).toEqual([]);

    offline.clear();
    await act(async () => screen.refetch());
    await settle();
    await move(occurrence(18), at(18, 12), "this_only");
    expect(sent).toEqual([["this_only", "18T08", undefined, "18T12"]]);
    expect(onScreen()).toEqual(onServer());
  });

  it("does not move an occurrence from its old day on a page still filled from before the change", async () => {
    await showCalendar("weekly");
    await move(occurrence(10), at(11), "all");
    held.add("list");
    await swipeTo(NEXT_WEEKS);
    sent = [];
    await move(occurrence(24), at(24, 12), "this_only");
    expect(lastToast()).toBe("This event changed in the meantime. Try again.");
    expect(sent).toEqual([]);

    held.clear();
    while (waiting.length > 0) await answer("list");
    expect(timesOnScreen()).toEqual(["18T08", "25T08"]);
    await move(occurrence(25), at(25, 12), "this_only");
    expect(sent).toEqual([["this_only", "25T08", undefined, "25T12"]]);
  });

  it("changes a day beyond every loaded week only when it was opened after the move", async () => {
    await showCalendar("weekly");
    await open({ type: "view", eventId: occurrence(66) });
    await press("edit", "this-only");
    await move(occurrence(10), at(11), "all");
    sent = [];
    await press("save");
    expect(sheetText()).toContain("form Standup 05T08");
    expect(lastToast()).toBe(SERIES_CHANGED_NOTICE);
    expect(sent).toEqual([]);

    await open({ type: "view", eventId: occurrence(67) });
    await press("edit", "this-only", "save");
    expect(sent).toEqual([["this_only", "06T08", "Standup", "06T08"]]);
  });

  it("changes a new day found by searching while the calendar could not be read again", async () => {
    await showCalendar("weekly");
    held.add("write");
    await move(occurrence(10), at(11), "all");
    offline.add("list");
    held.clear();
    await answer("write");
    sent = [];
    await open({ type: "view", eventId: occurrence(18) });
    await press("edit", "this-only", "save");
    expect(sent).toEqual([["this_only", "18T08", "Standup", "18T08"]]);
  });

  it("does not trust an old day because another event moved in the same weeks", async () => {
    await showCalendar("weekly");
    held.add("write");
    await move(occurrence(10), at(11), "all");
    offline.add("list");
    held.clear();
    await answer("write");
    await move("review", at(12, 16));
    sent = [];
    await move(occurrence(17), at(17, 12), "this_only");
    expect(sent).toEqual([]);
  });

  it.each([
    ["while the sheet of the moved one closes", () => undefined],
    ["after that sheet was closed", () => closeSheet()],
  ])("opens the day that is tapped %s", async (_, before) => {
    await showCalendar("daily");
    held.add("write");
    await move(occurrence(10), at(11), "all");
    await open({ type: "view", eventId: occurrence(10) });
    held.clear();
    await answer("write");
    expect(sheetText()).toBe("details Standup 11T08");
    await act(async () => before());
    await open({ type: "view", eventId: occurrence(10) });
    expect(sheetText()).toBe("details Standup 10T08");
  });

  it.each(["weekly", "daily"] as const)("keeps an open sheet on the occurrence of a %s series it shows", async (frequency) => {
    await showCalendar(frequency);
    held.add("write");
    await move(occurrence(10), at(11), "all");
    await open({ type: "view", eventId: occurrence(10) });
    expect(sheetText()).toBe("details Standup 11T08");
    await answer("write");
    expect(sheetText()).toBe("details Standup 11T08");

    sent = [];
    await press("delete", "this-only");
    await confirm("Delete");
    expect(sent).toEqual([["delete", "this_only", "11T08"]]);
  });

  it("changes the right day once it moved back to where it was", async () => {
    await showCalendar("weekly");
    await move(occurrence(10), at(11), "all");
    await move(occurrence(18), at(17), "all");
    expect(timesOnScreen()).toEqual(["10T08", "12T14", "17T08"]);
    await open({ type: "view", eventId: occurrence(10) });
    expect(sheetText()).toBe("details Standup 10T08");

    sent = [];
    await press("delete", "this-only");
    await confirm("Delete");
    expect(sent).toEqual([["delete", "this_only", "10T08"]]);
    expect(onScreen()).toEqual(onServer());
  });

  it("changes the day that was tapped after a daily series moved twice", async () => {
    await showCalendar("daily");
    await move(occurrence(10), at(11), "all");
    await move(occurrence(11), at(12), "all");
    sent = [];
    await move(occurrence(10), at(10, 12), "this_only");
    expect(sent).toEqual([["this_only", "10T08", undefined, "10T12"]]);
    expect(onScreen()).toEqual(onServer());
  });

  it("can still change its first occurrence when the calendar could not be read again", async () => {
    await showCalendar("weekly", at(10));
    held.add("write");
    await move("series", at(11), "all");
    offline.add("list");
    held.clear();
    await answer("write");
    sent = [];
    await move("series", at(11, 12), "this_only");
    expect(sent).toEqual([["this_only", "11T08", undefined, "11T12"]]);
  });

  it("opens an occurrence that was moved there and back while the calendar could not be read again", async () => {
    await showCalendar("weekly");
    held.add("write");
    await move(occurrence(10), at(11), "all");
    offline.add("list");
    held.clear();
    await answer("write");
    await pressToast("Undo");
    await open({ type: "view", eventId: occurrence(10) });
    offline.clear();
    await act(async () => screen.refetch());
    await settle();
    expect(sheetText()).toBe("details Standup 10T08");
    expect(onScreen()).toEqual(onServer());
  });

  it("goes back with Undo", async () => {
    await showCalendar("weekly");
    const before = onScreen();
    await move(occurrence(10), at(11), "all");
    expect(onScreen()).not.toEqual(before);
    await pressToast("Undo");
    expect(lastToast()).toBe("Event moved back");
    expect(onScreen()).toEqual(before);
    expect(onServer()).toEqual(before);
  });
});

it.each(["stored", "failed"])("saves a draft of another occurrence once a rename of its series is %s", async (outcome) => {
  await showCalendar("weekly");
  await failedDraftOfThe17th();
  held.add("write");
  mockTyped = "Renamed";
  await open({ type: "view", eventId: occurrence(10) });
  await press("edit", "all", "type", "save");
  mockTyped = "Typed";
  await pressToast("Open", 0);
  await press("save");
  expect(sent).toHaveLength(1);

  await answer("write", outcome === "failed" ? "fail" : "answer");
  held.clear();
  sent = [];
  await press("save");
  expect(sent).toEqual([["this_only", "17T08", "Typed", "17T08"]]);
  expect(sheetText()).toBe("closed");
  expect(onScreen()).toEqual(onServer());
});

describe("once a series was renamed", () => {
  beforeEach(async () => {
    await showCalendar("weekly");
    await rename(occurrence(10), "all", "Renamed");
    sent = [];
  });

  it("takes a second change to an occurrence while the first is on its way", async () => {
    held.add("write");
    await move(occurrence(17), at(17, 10), "this_only");
    await move(occurrence(17), at(17, 12), "this_only");
    await rename(occurrence(17), "this-only", "Alone");
    held.clear();
    while (waiting.length > 0) await answer("write");
    await settle();
    expect(timesOnScreen()).toEqual(["10T08", "12T14", "17T12"]);
    expect(onScreen().at(-1)).toContain("Alone");
    expect(onScreen()).toEqual(onServer());
  });

  it("takes a change while the calendar is read again after another save", async () => {
    held.add("list");
    await move("review", at(12, 16));
    await move(occurrence(17), at(17, 12), "this_only");
    expect(sent.at(-1)).toEqual(["this_only", "17T08", undefined, "17T12"]);
  });

  it("saves a draft again after its save and the reread both failed", async () => {
    offline.add("write").add("list");
    await rename(occurrence(17), "this-only", "Typed");
    await pressToast("Open");
    offline.clear();
    sent = [];
    await press("save");
    expect(sent).toEqual([["this_only", "17T08", "Typed", "17T08"]]);
    expect(sheetText()).toBe("closed");
  });
});

it("continues with the new series after this and following events moved", async () => {
  await showCalendar("weekly");
  await move(occurrence(10), at(11), "this_and_future");
  expect(timesOnScreen()).toEqual(["11T08", "12T14", "18T08"]);
  expect(onScreen()).toEqual(onServer());
  const half = screen.events.find(({ start }) => iso(start) === iso(at(18)))?.id ?? "";
  await move(half, at(18, 12), "this_only");
  expect(timesOnScreen()).toEqual(["11T08", "12T14", "18T12"]);
  expect(onScreen()).toEqual(onServer());
});

it("leaves a later move alone when an older Undo is tapped", async () => {
  await showCalendar("weekly");
  await move(occurrence(10), at(10, 10), "this_only");
  await move(screen.events.find(({ start }) => iso(start) === iso(at(10, 10)))?.id ?? "", at(10, 14), "this_only");
  sent = [];
  await pressToast("Undo", 0);
  expect(sent).toEqual([]);
  expect(timesOnScreen()).toEqual(["10T14", "12T14", "17T08"]);
});

describe("undoing the move of one occurrence", () => {
  it("gives it back to its series, which takes it along from then on", async () => {
    await showCalendar("weekly");
    const before = onScreen();
    await move(occurrence(10), at(10, 10), "this_only");
    await pressToast("Undo");
    expect(sent.at(-1)).toEqual(["delete", "this_only", "10T08", "row-1"]);
    expect(lastToast()).toBe("Event moved back");
    expect(onScreen()).toEqual(before);

    await move(occurrence(17), at(18), "all");
    expect(timesOnScreen()).toEqual(["11T08", "12T14", "18T08"]);
    expect(onScreen()).toEqual(onServer());
  });

  it("moves one back that already had a row of its own", async () => {
    await showCalendar("weekly");
    await move(occurrence(10), at(10, 10), "this_only");
    await move("row-1", at(10, 14), "this_only");
    await pressToast("Undo");
    expect(sent.at(-1)).toEqual(["update", "row-1", undefined, "10T10"]);
    expect(timesOnScreen()).toEqual(["10T10", "12T14", "17T08"]);
    expect(onScreen()).toEqual(onServer());
  });

  it("leaves it alone when it was changed on another device", async () => {
    await showCalendar("weekly");
    await move(occurrence(10), at(10, 10), "this_only");
    change(row("row-1"), { title: "Renamed elsewhere" });
    await pressToast("Undo");
    expect(lastToast()).toBe(CHANGED_AGAIN);
    expect(onScreen().at(0)).toContain("10T10 Renamed elsewhere row-1");
    expect(onScreen()).toEqual(onServer());
  });
});

it("moves an occurrence with a row of its own and those after it to one new series, which its open sheet follows", async () => {
  await showCalendar("weekly");
  await move(occurrence(10), at(11, 10), "this_only");
  await open({ type: "view", eventId: "row-1" });
  await move("row-1", at(12, 10), "this_and_future");
  expect(sent.at(-1)).toEqual(["this_and_future", "10T08", undefined, "12T10"]);
  expect(timesOnScreen()).toEqual(["12T10", "12T14", "19T10"]);
  expect(onScreen()).toEqual(onServer());
  expect(sheetText()).toContain("details Standup 12T10");
});

it("does not undo over a move of the series on another device", async () => {
  await showCalendar("weekly");
  await move(occurrence(10), at(10, 9), "all");
  change(row("series"), { start: iso(at(3, 12)), end: iso(at(3, 13)) });
  await pressToast("Undo");
  expect(lastToast()).toBe(CHANGED_AGAIN);
  expect(timesOnScreen()).toEqual(["10T12", "12T14", "17T12"]);
  expect(onScreen()).toEqual(onServer());
});

describe("while one occurrence is being moved to a row of its own", () => {
  const savedRule = () => mockServer.updateEvent.mock.calls.at(-1)?.[1].recurrence;

  it("does not repeat that row with the rule a form opened before it started from", async () => {
    await showCalendar("weekly");
    await open({ type: "view", eventId: occurrence(10) });
    await press("edit", "this-only", "type");
    await move(occurrence(10), at(11), "this_only");
    await press("save");
    expect(sent.at(-1)?.slice(0, 3)).toEqual(["update", expect.stringMatching(/^row-/), "Typed"]);
    expect(savedRule()).toBeUndefined();
  });

  it("repeats that row with a rule chosen in a form opened after it", async () => {
    await showCalendar("weekly");
    held.add("write");
    await move(occurrence(10), at(11), "this_only");
    await open({ type: "view", eventId: occurrence(10) });
    held.clear();
    await answer("write");
    await press("edit", "this-only", "repeat", "save");
    expect(savedRule()).toBe(JSON.stringify({ frequency: "monthly", interval: 1 }));
  });

  it("keeps that rule when the failed change is opened again before its event is loaded", async () => {
    await showCalendar("weekly");
    await move(occurrence(10), at(11), "this_only");
    await open({ type: "view", eventId: rows.at(-1)?.id ?? "" });
    await press("edit", "this-only", "repeat");
    offline.add("write").add("detail");
    await press("save");
    await swipeTo(NEXT_WEEKS);
    client.removeQueries({ type: "inactive" });
    await pressToast("Open");
    mockServer.updateEvent.mockClear();
    await press("save");
    expect(lastToast()).toContain("isn't loaded");
    offline.clear();
    await act(async () => client.refetchQueries({ queryKey: QUERY_KEYS.eventDetailsRoot() }));
    await settle();
    await press("save");
    expect(savedRule()).toBe(JSON.stringify({ frequency: "monthly", interval: 1 }));
  });
});

it("does not save an open form while its series is being changed", async () => {
  await showCalendar("weekly");
  await open({ type: "view", eventId: occurrence(17) });
  await press("edit", "this-only", "type");
  held.add("write");
  await move(occurrence(10), at(11), "all");
  sent = [];
  await press("save");
  expect(sheetText()).toContain("form Typed 17T08");
  expect(lastToast()).toBe(SERIES_SAVING_NOTICE);
  await answer("write");
  await press("save");
  expect(sheetText()).toContain("form Typed 17T08");
  expect(lastToast()).toBe(SERIES_CHANGED_NOTICE);
  expect(sent).toEqual([]);
});

it("keeps a series locked while a change made during its reread is on its way", async () => {
  await showCalendar("weekly");
  held.add("write").add("list");
  await move(occurrence(10), at(11), "all");
  await answer("write");
  await drop("review", at(12, 16));
  while (waiting.some(({ name }) => name === "list")) await answer("list");
  sent = [];
  await move(occurrence(17), at(17, 12), "this_only");
  expect(lastToast()).toBe(SERIES_SAVING_NOTICE);
  expect(sent).toEqual([]);

  held.clear();
  while (waiting.length > 0) await answer(waiting[0]?.name ?? "");
  await settle();
  expect(onScreen()).toEqual(onServer());
});

it("keeps a series locked until its last change is read again", async () => {
  await showCalendar("weekly");
  await open({ type: "view", eventId: occurrence(17) });
  held.add("write");
  await move(occurrence(10), at(11), "all");
  held.add("list").add("detail");
  await answer("write");
  await pressToast("Undo");
  // Moving a whole series reads its row first.
  await answer("detail");
  await answer("write");
  sent = [];
  await move(occurrence(17), at(17, 12), "this_only");
  expect(lastToast()).toBe(SERIES_SAVING_NOTICE);
  expect(sent).toEqual([]);
});

it("shows and edits the newest title, not the one from a month read before it changed", async () => {
  await showCalendar("weekly");
  row("review").title = "Renamed elsewhere";
  await act(async () => screen.refetch());
  await settle();
  held.add("write");
  await drop("review", at(12, 16));
  await open({ type: "view", eventId: "review" });
  expect(sheetText()).toBe("details Renamed elsewhere 12T16");
  await press("edit");
  expect(sheetText()).toBe("loading");
  held.clear();
  await answer("write");
  expect(sheetText()).toBe("form Renamed elsewhere 12T16 []");
});

const ENDS = ["answer", "fail"] as const;
it.each(ENDS.flatMap((first) => ENDS.flatMap((second) => ENDS.map((third) => [first, second, third] as const))))(
  "shows what the server has after three moves of one occurrence end in %s, %s and %s",
  async (first, second, third) => {
    await showCalendar("weekly");
    held.add("write");
    await move(occurrence(10), at(10, 10), "this_only");
    await move(occurrence(10), at(10, 12), "this_only");
    await answer("write", first);
    await drop(screen.events.find(({ start }) => iso(start).startsWith("2099-03-10"))?.id ?? "", at(10, 14));
    await act(async () => screen.moves.answerScope("this_only"));
    await settle();
    await answer("write", second);
    await answer("write", third);

    expect(onScreen()).toEqual(onServer());
    const last = third === "answer" ? "10T14" : second === "answer" ? "10T12" : first === "answer" ? "10T10" : "10T08";
    expect(timesOnScreen()).toEqual([last, "12T14", "17T08"]);
  },
);

it("deletes the first occurrence's own row, not the series, after it was moved alone", async () => {
  await showCalendar("weekly", at(10));
  await move("series", at(10, 10), "this_only");
  await open({ type: "view", eventId: "series" });
  await press("delete", "this-only");
  await confirm("Delete");
  expect(timesOnScreen()).toEqual(["12T14", "17T08"]);
  expect(onScreen()).toEqual(onServer());
});

it("keeps the form when its event is deleted elsewhere, and offers the text back when saving fails", async () => {
  await showCalendar("weekly");
  await open({ type: "view", eventId: "review" });
  await press("edit", "type");
  rows = rows.filter(({ id }) => id !== "review");
  await act(async () => screen.refetch());
  await settle();
  expect(sheetText()).toBe("form Typed 12T14 []");

  await press("save");
  expect(lastToast()).toBe("Couldn't save “Typed”");
  await pressToast("Open");
  expect(sheetText()).toBe("form Typed 12T14 [Event not found]");
});

it("asks before a failed draft replaces what is being typed, and keeps offering it", async () => {
  await showCalendar("weekly");
  await failedDraftOfThe17th();
  await open({ type: "view", eventId: "review" });
  mockTyped = "Half typed";
  await press("edit", "type");
  await pressToast("Open");
  expect(sheetText()).toBe("form Half typed 12T14 []");
  const offers = mockToast.mock.calls.length;
  await confirm("Keep Editing");
  expect(sheetText()).toBe("form Half typed 12T14 []");
  expect(mockToast.mock.calls.slice(offers).map(([message]) => message)).toEqual(["Couldn't save “Typed”"]);

  await pressToast("Open");
  await confirm("Discard Changes");
  expect(sheetText()).toBe("form Typed 17T08 [offline]");
});
