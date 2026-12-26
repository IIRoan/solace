/** @jest-environment jsdom */

import React, { act } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";

jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: {},
}));

jest.mock("@/lib/e2ee-notification-title", () => ({
  encryptReminderTitle: jest.fn(),
}));

jest.mock("@workspace/logger", () => ({
  createLogger: () => ({
    debug: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
  }),
}));

jest.mock("@workspace/ui/lib/toast", () => ({ toast: { warning: jest.fn() } }));

import { useMoveCalendarEvent } from "@/hooks/use-move-calendar-event";
import { toast } from "@workspace/ui/lib/toast";
import type { CalendarEvent, RecurrenceEditScope } from "@workspace/calendar-core";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type MoveHook = ReturnType<typeof useMoveCalendarEvent>;
type CalendarWrites = Parameters<typeof useMoveCalendarEvent>[0];

const KEY = ["events", "2026-06"];
const CHANGED_AGAIN = "This event was changed again, so this can't be undone.";

const single = {
  id: "event-1",
  title: "Standup",
  allDay: false,
  start: new Date("2026-06-08T09:00:00.000Z"),
  end: new Date("2026-06-08T09:30:00.000Z"),
  updatedAt: new Date("2026-06-01T08:00:00.000Z"),
} as CalendarEvent;
const occurrence = {
  ...single,
  id: "series-1_2026-06-08T09:00:00.000Z",
  parentEventId: "series-1",
  isRecurringInstance: true,
} as CalendarEvent;
const seriesRow = { ...single, id: "series-1", recurrence: "FREQ=WEEKLY" } as CalendarEvent;

const before = {
  start: "2026-06-08T09:00:00.000Z",
  end: "2026-06-08T09:30:00.000Z",
  allDay: false,
  timezone: "UTC",
};
const update = {
  start: "2026-06-09T09:00:00.000Z",
  end: "2026-06-09T09:30:00.000Z",
  allDay: false,
  timezone: "UTC",
};
/** Without the zone of whoever drags, because a series repeats in its own. */
const timesOf = ({ start, end, allDay }: typeof update) => ({ start, end, allDay });
const movedTimes = { start: new Date(update.start), end: new Date(update.end), updatedAt: new Date("2026-06-01T08:01:00.000Z") };
const changedLater = { updatedAt: new Date("2026-06-01T08:02:00.000Z") };

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
let hook: MoveHook;
const updateEvent = jest.fn<CalendarWrites["updateEvent"]>();
const editRecurringEvent = jest.fn<CalendarWrites["editRecurringEvent"]>();

function Harness({ onReady }: { onReady: (value: MoveHook) => void }) {
  const value = useMoveCalendarEvent({ updateEvent, editRecurringEvent });
  React.useEffect(() => {
    onReady(value);
  }, [value, onReady]);
  return null;
}

function captureHook(value: MoveHook) {
  hook = value;
}

/** Drops the event on its new time, answers the scope question when there is one and shows the stored result. */
async function drop(event: CalendarEvent, scope?: RecurrenceEditScope, stored = event) {
  queryClient.setQueryData(KEY, [event]);
  const saved = { ...stored, ...movedTimes };
  updateEvent.mockResolvedValue(saved);
  editRecurringEvent.mockResolvedValue(saved);
  let moving: ReturnType<MoveHook["moveEvent"]> | undefined;
  await act(async () => {
    moving = hook.moveEvent({ id: event.id, title: event.title } as never, update);
  });
  if (scope) {
    await act(async () => hook.scopePrompt.onSelect(scope));
  }
  const moved = await moving;
  queryClient.setQueryData(KEY, [saved]);
  return { saved, undo: moved?.undo };
}

describe("useMoveCalendarEvent", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    queryClient = new QueryClient();
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Harness onReady={captureHook} />
        </QueryClientProvider>,
      );
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    queryClient.clear();
    container.remove();
  });

  it("moves an event that stands alone without asking, and back again", async () => {
    const { undo } = await drop(single);

    expect(hook.scopePrompt.open).toBe(false);
    expect(updateEvent).toHaveBeenCalledWith(single.id, update);

    await undo?.();

    expect(updateEvent).toHaveBeenCalledTimes(2);
    expect(updateEvent).toHaveBeenLastCalledWith(single.id, before);
    expect(editRecurringEvent).not.toHaveBeenCalled();
  });

  it("puts an event back in the time zone it was stored in", async () => {
    const { undo } = await drop({ ...single, timezone: "America/New_York" } as CalendarEvent);
    await undo?.();
    expect(updateEvent).toHaveBeenLastCalledWith(single.id, { ...before, timezone: "America/New_York" });
  });

  it("asks which occurrences change and saves the cached pre-drag event", async () => {
    queryClient.setQueryData(KEY, [occurrence]);
    editRecurringEvent.mockResolvedValue(occurrence);
    let moving: ReturnType<MoveHook["moveEvent"]> | undefined;
    act(() => {
      moving = hook.moveEvent({ id: occurrence.id, title: "Standup" } as never, update);
    });
    expect(hook.scopePrompt.open).toBe(true);
    expect(hook.scopePrompt.eventTitle).toBe("Standup");

    await act(async () => hook.scopePrompt.onSelect("this_and_future"));

    await expect(moving).resolves.toEqual({ undo: null });
    expect(hook.scopePrompt.open).toBe(false);
    expect(editRecurringEvent).toHaveBeenCalledWith({
      event: occurrence,
      scope: "this_and_future",
      updates: timesOf(update),
    });
  });

  it("moves one occurrence back through the row its move created", async () => {
    const { saved, undo } = await drop(occurrence, "this_only", {
      ...single,
      id: "detached-1",
      parentEventId: "series-1",
    } as CalendarEvent);

    await undo?.();

    expect(editRecurringEvent).toHaveBeenLastCalledWith({
      event: saved,
      scope: "this_only",
      updates: timesOf(before),
      undoes: { event: occurrence, saved },
    });
  });

  it("moves a whole series back through the occurrence that was dragged", async () => {
    const { saved, undo } = await drop(occurrence, "all");
    queryClient.setQueryData(KEY, [
      { ...occurrence, ...movedTimes, id: `series-1_${update.start}` },
    ]);

    await undo?.();

    expect(editRecurringEvent).toHaveBeenLastCalledWith({
      event: { ...occurrence, start: movedTimes.start, end: movedTimes.end },
      scope: "all",
      updates: timesOf(before),
      undoes: { event: occurrence, saved },
    });
  });

  it("moves a whole series back through its own row when that was dragged", async () => {
    const { saved, undo } = await drop(seriesRow, "all");

    await undo?.();

    expect(editRecurringEvent).toHaveBeenLastCalledWith({
      event: saved,
      scope: "all",
      updates: timesOf(before),
      undoes: { event: seriesRow, saved },
    });
  });

  it("puts a series back while the month on screen still shows it as it was", async () => {
    const { undo } = await drop(occurrence, "all");
    queryClient.setQueryData(KEY, [occurrence]);
    await undo?.();
    expect(editRecurringEvent).toHaveBeenCalledTimes(2);
  });

  const detached = { ...single, id: "detached-1", parentEventId: "series-1" } as CalendarEvent;

  it.each([
    ["an event", single, undefined, { ...single, ...movedTimes, end: new Date("2026-06-09T12:00:00.000Z") }],
    // The next occurrence of a daily series stands where this one was moved to.
    ["a series", occurrence, "all", { ...occurrence, ...movedTimes, ...changedLater, id: `series-1_${update.start}` }],
    ["the occurrence it was made on", detached, "all", { ...detached, ...movedTimes, end: new Date("2026-06-09T12:00:00.000Z") }],
  ] as const)("keeps a later change to %s instead of undoing over it", async (_label, event, scope, shown) => {
    const { undo } = await drop(event, scope);
    updateEvent.mockClear();
    editRecurringEvent.mockClear();
    queryClient.setQueryData(KEY, [shown]);

    await expect(undo?.()).rejects.toThrow(CHANGED_AGAIN);

    expect(updateEvent).not.toHaveBeenCalled();
    expect(editRecurringEvent).not.toHaveBeenCalled();
  });

  it("undoes only the last of two moves of a series, before the first is read again", async () => {
    const first = await drop(occurrence, "all");
    const second = await drop({ ...occurrence, ...movedTimes, id: `series-1_${update.start}` } as CalendarEvent, "all");
    editRecurringEvent.mockClear();

    await expect(first.undo?.()).rejects.toThrow(CHANGED_AGAIN);
    expect(editRecurringEvent).not.toHaveBeenCalled();
    await second.undo?.();
    expect(editRecurringEvent).toHaveBeenCalledTimes(1);
  });

  it("offers no way back when a shorter occurrence of its own set the others' length", async () => {
    const long = { ...detached, end: new Date("2026-06-08T11:00:00.000Z") };
    const { undo } = await drop(long, "all");
    expect(undo).toBeNull();
  });

  it("says when a drag left the guests of a moved occurrence without an email", async () => {
    const message = "Guests weren't emailed.";
    await drop(occurrence, "this_only", {
      ...occurrence,
      warnings: [{ code: "guests_not_emailed", message }],
    } as CalendarEvent);
    expect(toast.warning).toHaveBeenCalledWith(message);
  });

  it("saves nothing when the question is dismissed", async () => {
    queryClient.setQueryData(KEY, [occurrence]);
    let moving: ReturnType<MoveHook["moveEvent"]> | undefined;
    act(() => {
      moving = hook.moveEvent({ id: occurrence.id, title: "Standup" } as never, update);
    });

    await act(async () => hook.scopePrompt.onOpenChange(false));

    await expect(moving).resolves.toBeNull();
    expect(editRecurringEvent).not.toHaveBeenCalled();
  });
});
