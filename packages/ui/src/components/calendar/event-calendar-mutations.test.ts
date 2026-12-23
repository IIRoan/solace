import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("sonner", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

import { toast } from "sonner";

import {
  buildDraggedEventUpdate,
  persistDraggedCalendarEvent,
  type MoveCalendarEvent,
} from "./event-calendar-mutations";
import type { CalendarEvent } from "./types";

const baseEvent: CalendarEvent = {
  id: "event-1",
  title: "Standup",
  calendarId: "cal-1",
  userId: "user-1",
  allDay: false,
  start: new Date("2026-06-01T09:00:00.000Z"),
  end: new Date("2026-06-01T10:00:00.000Z"),
  createdAt: new Date("2026-05-01T00:00:00.000Z"),
  updatedAt: new Date("2026-05-01T00:00:00.000Z"),
};

const movedTimes = {
  start: new Date("2026-06-02T11:00:00.000Z"),
  end: new Date("2026-06-02T12:00:00.000Z"),
};

describe("buildDraggedEventUpdate", () => {
  it("sends only timing fields so no plaintext content leaves the device", () => {
    const body = buildDraggedEventUpdate(
      {
        start: new Date("2026-06-01T09:00:00.000Z"),
        end: new Date("2026-06-01T10:00:00.000Z"),
        allDay: false,
      },
      "Europe/Amsterdam",
    );

    expect(body).toEqual({
      start: "2026-06-01T09:00:00.000Z",
      end: "2026-06-01T10:00:00.000Z",
      allDay: false,
      timezone: "Europe/Amsterdam",
    });
  });
});

describe("persistDraggedCalendarEvent", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Object.defineProperty(globalThis.navigator, "onLine", {
      configurable: true,
      value: true,
    });
  });

  const moved = { ...baseEvent, ...movedTimes };
  const longer = { ...baseEvent, end: new Date("2026-06-01T11:00:00.000Z") };

  async function drag(moveEvent: MoveCalendarEvent, updatedEvent = moved, verb?: "resized") {
    await persistDraggedCalendarEvent({
      timezone: "UTC",
      timeFormat: "24h",
      moveEvent,
      originalEvent: baseEvent,
      updatedEvent,
      verb,
    });
  }

  async function clickUndo() {
    const options = jest.mocked(toast.success).mock.calls[0]?.[1];
    const { action } = options as { action: { label: string; onClick: () => void } };
    expect(action.label).toBe("Undo");
    jest.mocked(toast.success).mockClear();
    action.onClick();
    await Promise.resolve();
    await Promise.resolve();
  }

  it("saves the new times against the pre-drag event", async () => {
    const moveEvent = jest.fn<MoveCalendarEvent>().mockResolvedValue({ undo: null });

    await drag(moveEvent);

    expect(moveEvent).toHaveBeenCalledWith(baseEvent, {
      start: "2026-06-02T11:00:00.000Z",
      end: "2026-06-02T12:00:00.000Z",
      allDay: false,
      timezone: "UTC",
    });
    expect(toast.success).toHaveBeenCalledWith('Event "Standup" moved', expect.anything());
  });

  it("says resized when an event is resized", async () => {
    const moveEvent = jest.fn<MoveCalendarEvent>().mockResolvedValue({ undo: null });

    await drag(moveEvent, longer, "resized");

    expect(moveEvent).toHaveBeenCalledWith(
      baseEvent,
      expect.objectContaining({ end: "2026-06-01T11:00:00.000Z" }),
    );
    expect(toast.success).toHaveBeenCalledWith('Event "Standup" resized', expect.anything());
  });

  it("discards the drop silently when the scope prompt is cancelled", async () => {
    await drag(jest.fn<MoveCalendarEvent>().mockResolvedValue(null));

    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("offers no Undo when the move has no way back", async () => {
    await drag(jest.fn<MoveCalendarEvent>().mockResolvedValue({ undo: null }));

    expect(jest.mocked(toast.success).mock.calls[0]?.[1]).not.toHaveProperty("action");
  });

  it.each([
    ["moved", undefined, moved, "Event moved back"],
    ["resized", "resized", longer, "Event length restored"],
  ] as const)("puts a %s event back when Undo is chosen", async (_label, verb, dropped, message) => {
    const undo = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
    await drag(jest.fn<MoveCalendarEvent>().mockResolvedValue({ undo }), dropped, verb);

    expect(undo).not.toHaveBeenCalled();
    await clickUndo();

    expect(undo).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith(message, { position: "bottom-left" });
  });

  it("says why an Undo was refused", async () => {
    const reason = "This event was changed again, so this can't be undone.";
    const undo = jest.fn<() => Promise<void>>().mockRejectedValue(new Error(reason));
    await drag(jest.fn<MoveCalendarEvent>().mockResolvedValue({ undo }));

    await clickUndo();

    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "Failed to move event",
      expect.objectContaining({ description: reason }),
    );
  });

  describe("when saving fails", () => {
    async function failedResizeToast(error: unknown) {
      await persistDraggedCalendarEvent({
        timezone: "UTC",
        timeFormat: "24h",
        moveEvent: jest.fn<MoveCalendarEvent>().mockRejectedValue(error),
        originalEvent: baseEvent,
        updatedEvent: { ...baseEvent, end: new Date("2026-06-01T11:00:00.000Z") },
        verb: "resized",
      });
      const [title, options] = jest.mocked(toast.error).mock.calls[0] ?? [];
      return [title, options?.description];
    }
    const refused = (statusCode: number, code: string, details?: object) => ({
      error: "Refused",
      code,
      message: "The API's own words",
      statusCode,
      ...(details ? { details } : {}),
    });

    it.each([
      [
        "a missing permission",
        refused(403, "FORBIDDEN"),
        ["Permission denied", "You don't have permission to resize this event"],
      ],
      [
        "an event deleted elsewhere",
        refused(404, "EVENT_NOT_FOUND"),
        ["Event not found", "This event is no longer available."],
      ],
      [
        "every field the schema refused",
        refused(400, "VALIDATION", {
          issues: [
            { path: "start", message: "Invalid start" },
            { path: "end", message: "Invalid end" },
          ],
        }),
        ["Validation error", "Invalid start, Invalid end"],
      ],
      [
        "a rule the API explains",
        refused(400, "VALIDATION", { field: "end" }),
        ["Validation error", "The API's own words"],
      ],
      [
        "an unreachable server",
        { error: "Network Error", message: "Unable to connect", statusCode: 0 },
        ["Network error", "Check your connection and try again"],
      ],
      [
        "anything else",
        refused(500, "INTERNAL"),
        ["Failed to resize event", "The API's own words"],
      ],
    ])("names %s", async (_label, error, expected) => {
      await expect(failedResizeToast(error)).resolves.toEqual(expected);
    });
  });
});
