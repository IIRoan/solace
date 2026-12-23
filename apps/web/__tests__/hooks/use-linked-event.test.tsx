/** @jest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

jest.mock("@workspace/logger", () => ({ createLogger: () => ({ error: jest.fn() }) }));
jest.mock("@workspace/ui/lib/toast", () => ({ toast: { error: jest.fn(), dismiss: jest.fn() } }));

import { useLinkedEvent } from "@/hooks/use-linked-event";
import { toast } from "@workspace/ui/lib/toast";
import type { CalendarEvent } from "@workspace/calendar-core";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const event = { id: "event-1", title: "Standup" } as CalendarEvent;
const load = jest.fn<(eventId: string) => Promise<CalendarEvent>>();
const show = jest.fn<(event: CalendarEvent, open: string) => void>();
let container: HTMLDivElement;
let root: Root;

/** `open` stands for what the page shows, which the callback closes over like the editor does. */
function LinkedEvent({ ready, open, eventId }: { ready: boolean; open: string; eventId: string }) {
  useLinkedEvent({ eventId, ready, load, show: (loaded) => show(loaded, open) });
  return null;
}

const render = (ready: boolean, open = "nothing", eventId = event.id) =>
  act(async () => root.render(<LinkedEvent ready={ready} open={open} eventId={eventId} />));

beforeEach(() => {
  jest.resetAllMocks();
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => act(() => root.unmount()));

it("opens a linked event once, as soon as Calendar is ready", async () => {
  load.mockResolvedValue(event);
  await render(false);
  expect(load).not.toHaveBeenCalled();
  await render(true);
  await render(true);
  expect(load.mock.calls).toEqual([["event-1"]]);
  expect(show.mock.calls).toEqual([[event, "nothing"]]);
  expect(toast.error).not.toHaveBeenCalled();
});

it("shows a slow event over what is open by then, and not at all after leaving Calendar", async () => {
  let finish: (loaded: CalendarEvent) => void = () => undefined;
  load.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  await render(true);
  await render(true, "another event");
  await act(async () => finish(event));
  expect(load).toHaveBeenCalledTimes(1);
  expect(show.mock.calls).toEqual([[event, "another event"]]);

  act(() => root.unmount());
  root = createRoot(container);
  await render(true);
  act(() => root.unmount());
  await act(async () => finish(event));
  expect(show).toHaveBeenCalledTimes(1);
});

it("offers another try when a linked event doesn't load", async () => {
  load.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(event);
  await render(true);
  expect(toast.error).toHaveBeenCalledTimes(1);
  const [title, options] = jest.mocked(toast.error).mock.calls[0] ?? [];
  expect(title).toBe("Couldn't open the event");
  const { action } = options as { action: { label: string; onClick: () => void } };
  expect(action.label).toBe("Try again");

  await act(async () => action.onClick());

  expect(load.mock.calls).toEqual([["event-1"], ["event-1"]]);
  expect(show).toHaveBeenCalledTimes(1);
  expect(toast.error).toHaveBeenCalledTimes(1);
});

it("says a deleted linked event is gone without offering another try", async () => {
  load.mockRejectedValue({
    error: "Not Found",
    code: "EVENT_NOT_FOUND",
    message: "Event not found",
    statusCode: 404,
  });
  await render(true);
  expect(jest.mocked(toast.error).mock.calls).toEqual([["This event is no longer in your calendar."]]);
});

it("takes the offer back once another link is followed", async () => {
  load.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(event);
  jest.mocked(toast.error).mockReturnValue("offer");
  await render(true);
  expect(toast.dismiss).not.toHaveBeenCalled();
  await render(true, "nothing", "event-2");
  expect(jest.mocked(toast.dismiss).mock.calls).toEqual([["offer"]]);
  expect(load.mock.calls).toEqual([["event-1"], ["event-2"]]);
});
