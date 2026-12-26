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

jest.mock("sonner", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

jest.mock("@/hooks/use-settings", () => ({
  useSettings: () => ({ settings: null }),
}));

jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: { restoreTrashedEvent: jest.fn() },
}));

jest.mock("@workspace/logger", () => ({
  createLogger: () => ({
    debug: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
  }),
}));

import { toast } from "sonner";
import { calendarApiService } from "@/lib/calendar-api-service";
import { useEventDeletePrompt } from "@/hooks/use-event-delete-prompt";
import type { CalendarEvent } from "@workspace/ui/components/calendar";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Prompt = ReturnType<typeof useEventDeletePrompt>;

const single = {
  id: "event-1",
  title: "Planning",
  start: new Date("2026-06-08T09:00:00.000Z"),
  end: new Date("2026-06-08T10:00:00.000Z"),
  calendarId: "calendar-1",
  userId: "user-1",
} as CalendarEvent;

const occurrence = {
  ...single,
  id: "series-1_2026-06-08T09:00:00.000Z",
  title: "Standup",
  parentEventId: "series-1",
  isRecurringInstance: true,
} as CalendarEvent;

let container: HTMLDivElement;
let root: Root;
let prompt: Prompt;
const deleteEvent = jest.fn(async (_id: string): Promise<string | null> => null);
const onDeleted = jest.fn();
const deleteRecurringEvent = jest.fn(async (_input: unknown): Promise<string | null> => null);

function Harness({ onReady }: { onReady: (value: Prompt) => void }) {
  const value = useEventDeletePrompt({ deleteEvent, deleteRecurringEvent }, onDeleted);
  React.useEffect(() => {
    onReady(value);
  }, [value, onReady]);
  return null;
}

function capturePrompt(value: Prompt) {
  prompt = value;
}

describe("useEventDeletePrompt", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Harness onReady={capturePrompt} />
        </QueryClientProvider>,
      );
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("asks for confirmation before deleting a single event", async () => {
    act(() => prompt.requestDelete(single));

    expect(prompt.confirmPrompt.open).toBe(true);
    expect(prompt.confirmPrompt.title).toBe("Delete “Planning”?");
    expect(prompt.scopePrompt.open).toBe(false);
    expect(deleteEvent).not.toHaveBeenCalled();

    await act(async () => prompt.confirmPrompt.onConfirm());

    expect(deleteEvent).toHaveBeenCalledWith("event-1");
    expect(prompt.confirmPrompt.open).toBe(false);
  });

  it("deletes nothing when the confirmation is cancelled", () => {
    act(() => prompt.requestDelete(single));
    act(() => prompt.confirmPrompt.onOpenChange(false));

    expect(prompt.confirmPrompt.open).toBe(false);
    expect(deleteEvent).not.toHaveBeenCalled();
  });

  it("says when a delete is under way and reports only one that succeeded", async () => {
    let fail: (error: Error) => void = () => {};
    deleteEvent.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    act(() => prompt.requestDelete(single));
    act(() => prompt.confirmPrompt.onConfirm());
    expect(prompt.deletingId).toBe(single.id);

    await act(async () => fail(new Error("offline")));
    expect(prompt.deletingId).toBeNull();
    expect(toast.error).toHaveBeenCalledWith("Failed to delete event", expect.anything());
    expect(onDeleted).not.toHaveBeenCalled();

    act(() => prompt.requestDelete(single));
    await act(async () => prompt.confirmPrompt.onConfirm());
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it.each(["this_only", "this_and_future", "all"] as const)("asks which occurrences to delete for a recurring event (%s)", async (scope) => {
    act(() => prompt.requestDelete(occurrence));

    expect(prompt.scopePrompt.open).toBe(true);
    expect(prompt.confirmPrompt.open).toBe(false);

    await act(async () => prompt.scopePrompt.onSelect(scope));

    expect(deleteRecurringEvent).toHaveBeenCalledWith({
      event: occurrence,
      scope,
    });
    expect(deleteEvent).not.toHaveBeenCalled();
    expect(prompt.scopePrompt.open).toBe(false);
  });

  it("says an invitation is declined before it deletes all its dates", async () => {
    const attendee = { id: "p-1", eventId: "series-1", userId: "user-1", email: "me@solace.test", role: "attendee", status: "accepted" } as const;
    const invited = { ...occurrence, externalId: "uid-1", participants: [attendee] } as CalendarEvent;
    act(() => prompt.requestDelete(invited));
    act(() => prompt.scopePrompt.onSelect("all"));

    expect(deleteRecurringEvent).not.toHaveBeenCalled();
    expect(prompt.scopePrompt.open).toBe(false);
    expect(prompt.confirmPrompt).toMatchObject({ open: true, title: "Decline “Standup”?", confirmLabel: "Decline and remove" });

    await act(async () => prompt.confirmPrompt.onConfirm());
    expect(deleteRecurringEvent).toHaveBeenCalledWith({ event: invited, scope: "all" });
  });

  it("offers Undo when the delete left a trash entry, and restores from it", async () => {
    deleteEvent.mockResolvedValueOnce("trash-1");
    jest.mocked(calendarApiService.restoreTrashedEvent).mockResolvedValue({
      ...single,
      calendarId: "calendar-1",
    });
    act(() => prompt.requestDelete(single));
    await act(async () => prompt.confirmPrompt.onConfirm());

    const [message, options] = jest.mocked(toast.success).mock.calls.at(-1) ?? [];
    expect(message).toBe("Event moved to Trash");
    const action = (options as { action?: { label: string; onClick: () => void } } | undefined)?.action;
    expect(action?.label).toBe("Undo");

    await act(async () => action?.onClick());
    expect(calendarApiService.restoreTrashedEvent).toHaveBeenCalledWith("trash-1");
    expect(toast.success).toHaveBeenLastCalledWith("Event restored");
  });
});
