import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("sonner", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

import { toast } from "sonner";

import {
  buildDraggedEventUpdate,
  persistDraggedCalendarEvent,
  type MoveRecurringCalendarEvent,
} from "./event-calendar-mutations";
import type { CalendarEvent } from "./types";

type UpdateEvent = Parameters<typeof persistDraggedCalendarEvent>[0]["updateEvent"];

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
  });

  it("updates single events directly", async () => {
    const updateEvent = jest.fn<UpdateEvent>().mockResolvedValue(undefined);
    const moveRecurringEvent = jest.fn<MoveRecurringCalendarEvent>().mockResolvedValue(true);

    await persistDraggedCalendarEvent({
      timezone: "UTC",
      timeFormat: "24h",
      updateEvent,
      moveRecurringEvent,
      originalEvent: baseEvent,
      updatedEvent: { ...baseEvent, ...movedTimes },
    });

    expect(updateEvent).toHaveBeenCalledWith("event-1", {
      start: "2026-06-02T11:00:00.000Z",
      end: "2026-06-02T12:00:00.000Z",
      allDay: false,
      timezone: "UTC",
    });
    expect(moveRecurringEvent).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalled();
  });

  it("routes recurring occurrences through the scope prompt with the pre-drag event", async () => {
    const updateEvent = jest.fn<UpdateEvent>().mockResolvedValue(undefined);
    const moveRecurringEvent = jest.fn<MoveRecurringCalendarEvent>().mockResolvedValue(true);
    const occurrence: CalendarEvent = {
      ...baseEvent,
      id: "series-1_2026-06-01T09:00:00.000Z",
      parentEventId: "series-1",
      isRecurringInstance: true,
    };

    await persistDraggedCalendarEvent({
      timezone: "UTC",
      timeFormat: "24h",
      updateEvent,
      moveRecurringEvent,
      originalEvent: occurrence,
      updatedEvent: { ...occurrence, ...movedTimes },
    });

    expect(updateEvent).not.toHaveBeenCalled();
    expect(moveRecurringEvent).toHaveBeenCalledWith(occurrence, {
      start: "2026-06-02T11:00:00.000Z",
      end: "2026-06-02T12:00:00.000Z",
      allDay: false,
      timezone: "UTC",
    });
    expect(toast.success).toHaveBeenCalled();
  });

  it("discards the drop silently when the scope prompt is cancelled", async () => {
    const updateEvent = jest.fn<UpdateEvent>().mockResolvedValue(undefined);
    const moveRecurringEvent = jest.fn<MoveRecurringCalendarEvent>().mockResolvedValue(false);
    const series = {
      ...baseEvent,
      id: "series-1",
      recurrence: "FREQ=DAILY",
    };

    await persistDraggedCalendarEvent({
      timezone: "UTC",
      timeFormat: "24h",
      updateEvent,
      moveRecurringEvent,
      originalEvent: series,
      updatedEvent: { ...series, ...movedTimes },
    });

    expect(updateEvent).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("says resized and asks for the recurring scope when an occurrence is resized", async () => {
    const updateEvent = jest.fn<UpdateEvent>().mockResolvedValue(undefined);
    const moveRecurringEvent = jest.fn<MoveRecurringCalendarEvent>().mockResolvedValue(true);
    const occurrence: CalendarEvent = {
      ...baseEvent,
      id: "series-1_2026-06-01T09:00:00.000Z",
      parentEventId: "series-1",
      isRecurringInstance: true,
    };
    const longer = { ...occurrence, end: new Date("2026-06-01T11:00:00.000Z") };

    await persistDraggedCalendarEvent({
      timezone: "UTC",
      timeFormat: "24h",
      updateEvent,
      moveRecurringEvent,
      originalEvent: occurrence,
      updatedEvent: longer,
      verb: "resized",
    });

    expect(moveRecurringEvent).toHaveBeenCalledWith(occurrence, {
      start: "2026-06-01T09:00:00.000Z",
      end: "2026-06-01T11:00:00.000Z",
      allDay: false,
      timezone: "UTC",
    });
    expect(toast.success).toHaveBeenCalledWith(
      'Event "Standup" resized',
      expect.anything(),
    );
  });

  describe("when saving fails", () => {
    async function failedResizeToast(error: unknown) {
      Object.defineProperty(globalThis.navigator, "onLine", {
        configurable: true,
        value: true,
      });
      await persistDraggedCalendarEvent({
        timezone: "UTC",
        timeFormat: "24h",
        updateEvent: jest.fn<UpdateEvent>().mockRejectedValue(error),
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
