import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: {
    deleteEvent: jest.fn(),
    deleteRecurringEvent: jest.fn(),
    editRecurringEvent: jest.fn(),
    getEvent: jest.fn(),
    updateEvent: jest.fn(),
  },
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

import { calendarApiService } from "@/lib/calendar-api-service";
import type { CalendarEvent } from "@workspace/calendar-core";
import {
  persistRecurringEventDelete,
  persistRecurringEventEdit,
} from "@/hooks/use-calendar-data";

const api = jest.mocked(calendarApiService);

const occurrence = {
  id: "series-1_2026-06-08T09:00:00.000Z",
  parentEventId: "series-1",
  isRecurringInstance: true,
  title: "Standup",
  calendarId: "cal-1",
  userId: "user-1",
  allDay: false,
  start: new Date("2026-06-08T09:00:00.000Z"),
  end: new Date("2026-06-08T09:30:00.000Z"),
  createdAt: new Date("2026-05-01T00:00:00.000Z"),
  updatedAt: new Date("2026-05-01T00:00:00.000Z"),
} as CalendarEvent;

const moveUpdates = {
  start: "2026-06-08T10:00:00.000Z",
  end: "2026-06-08T10:30:00.000Z",
  allDay: false,
  timezone: "Europe/Amsterdam",
};

describe("persistRecurringEventEdit", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    api.editRecurringEvent.mockResolvedValue({ id: "result" } as never);
    api.updateEvent.mockResolvedValue({ id: "result" } as never);
  });

  it("edits a single occurrence with its original date and the strict update shape", async () => {
    await persistRecurringEventEdit({
      event: occurrence,
      scope: "this_only",
      updates: { ...moveUpdates, reminder: null, participants: [] },
    });

    expect(api.editRecurringEvent).toHaveBeenCalledWith("series-1", {
      editScope: "this_only",
      occurrenceDate: "2026-06-08T09:00:00.000Z",
      updates: {
        start: "2026-06-08T10:00:00.000Z",
        end: "2026-06-08T10:30:00.000Z",
        allDay: false,
        timezone: "Europe/Amsterdam",
        participants: [],
      },
    });
  });

  it("splits the series for this and following events", async () => {
    await persistRecurringEventEdit({
      event: occurrence,
      scope: "this_and_future",
      updates: { title: "Renamed" },
    });

    expect(api.editRecurringEvent).toHaveBeenCalledWith("series-1", {
      editScope: "this_and_future",
      occurrenceDate: "2026-06-08T09:00:00.000Z",
      updates: { title: "Renamed" },
    });
  });

  it("shifts the series anchor by the occurrence delta for all events", async () => {
    api.getEvent.mockResolvedValue({
      id: "series-1",
      start: "2026-06-01T09:00:00.000Z",
      end: "2026-06-01T09:30:00.000Z",
    } as never);

    await persistRecurringEventEdit({
      event: occurrence,
      scope: "all",
      updates: moveUpdates,
    });

    expect(api.getEvent).toHaveBeenCalledWith("series-1");
    expect(api.editRecurringEvent).toHaveBeenCalledWith("series-1", {
      editScope: "all",
      occurrenceDate: undefined,
      updates: {
        allDay: false,
        start: "2026-06-01T10:00:00.000Z",
        end: "2026-06-01T10:30:00.000Z",
        timezone: "Europe/Amsterdam",
      },
    });
  });

  it("takes an occurrence with a row of its own along when all events move", async () => {
    api.getEvent.mockResolvedValue({
      id: "series-1",
      recurrence: '{"frequency":"weekly","interval":1,"byWeekDay":[1]}',
      start: "2026-06-01T09:00:00.000Z",
      end: "2026-06-01T09:30:00.000Z",
    } as never);
    const detached = {
      ...occurrence,
      id: "exception-1",
      isRecurringInstance: false,
      start: new Date("2026-06-08T14:00:00.000Z"),
      end: new Date("2026-06-08T14:30:00.000Z"),
    };

    await persistRecurringEventEdit({
      event: detached,
      scope: "all",
      updates: { ...moveUpdates, start: "2026-06-09T15:00:00.000Z", end: "2026-06-09T15:30:00.000Z" },
    });

    expect(api.editRecurringEvent).toHaveBeenCalledWith("series-1", {
      editScope: "all",
      updates: {
        timezone: "Europe/Amsterdam",
        start: "2026-06-02T10:00:00.000Z",
        end: "2026-06-02T10:30:00.000Z",
        recurrence: '{"frequency":"weekly","interval":1,"byWeekDay":[2]}',
      },
      movedOccurrence: {
        eventId: "exception-1",
        start: "2026-06-09T15:00:00.000Z",
        end: "2026-06-09T15:30:00.000Z",
      },
    });
  });

  it.each([
    ["the form sends the stored rule along", '{"interval":1,"frequency":"weekly","byWeekDay":[1]}', '{"frequency":"weekly","interval":1,"byWeekDay":[2]}'],
    ["another rule was chosen", '{"frequency":"daily","interval":1}', '{"frequency":"daily","interval":1}'],
  ])("moves the weekday of the series only while it is still its own: %s", async (_name, sent, saved) => {
    const series = {
      ...occurrence,
      id: "series-1",
      parentEventId: null,
      isRecurringInstance: false,
      recurrence: '{"frequency":"weekly","interval":1,"byWeekDay":[1]}',
    };
    await persistRecurringEventEdit({
      event: series,
      scope: "all",
      updates: { ...moveUpdates, start: "2026-06-09T09:00:00.000Z", end: "2026-06-09T09:30:00.000Z", recurrence: sent },
    });
    const [, request] = api.editRecurringEvent.mock.calls[0]!;
    expect(request.updates.recurrence).toBe(saved);
    expect(request.movedOccurrence).toBeUndefined();
  });

  const biweeklySeries = {
    id: "series-1",
    recurrence: '{"frequency":"weekly","interval":2,"byWeekDay":[1,5]}',
    start: "2026-06-01T09:00:00.000Z",
    end: "2026-06-01T09:30:00.000Z",
  };

  it("makes the series all-day only when this edit did, not when the occurrence already was", async () => {
    api.getEvent.mockResolvedValue(biweeklySeries as never);
    const detached = {
      ...occurrence,
      id: "exception-1",
      isRecurringInstance: false,
      allDay: true,
      start: new Date("2026-06-09T00:00:00.000Z"),
      end: new Date("2026-06-10T00:00:00.000Z"),
    };
    const nextDay = { start: "2026-06-10T00:00:00.000Z", end: "2026-06-11T00:00:00.000Z", timezone: "UTC" };

    await persistRecurringEventEdit({ event: detached, scope: "all", updates: { ...nextDay, allDay: true } });

    const [, moved] = api.editRecurringEvent.mock.calls[0]!;
    expect(moved.updates).toEqual({
      timezone: "UTC",
      start: "2026-06-02T09:00:00.000Z",
      end: "2026-06-02T09:30:00.000Z",
      recurrence: '{"frequency":"weekly","interval":2,"byWeekDay":[2,6]}',
    });

    await persistRecurringEventEdit({
      event: { ...detached, allDay: false, start: new Date("2026-06-09T14:00:00.000Z"), end: new Date("2026-06-09T15:00:00.000Z") },
      scope: "all",
      updates: { start: "2026-06-09T00:00:00.000Z", end: "2026-06-10T00:00:00.000Z", timezone: "UTC", allDay: true },
    });

    const [, retimed] = api.editRecurringEvent.mock.calls[1]!;
    expect(retimed.updates).toEqual({
      allDay: true,
      timezone: "UTC",
      start: "2026-06-01T00:00:00.000Z",
      end: "2026-06-02T00:00:00.000Z",
    });
  });

  it("lets the days of this and following events move with the first of them", async () => {
    await persistRecurringEventEdit({
      event: { ...occurrence, recurrence: JSON.stringify({ frequency: "weekly", interval: 1, byWeekDay: [1] }) },
      scope: "this_and_future",
      updates: { start: "2026-06-09T09:00:00.000Z", end: "2026-06-09T09:30:00.000Z" },
    });
    const { updates } = api.editRecurringEvent.mock.calls[0]?.[1] ?? {};
    expect(JSON.parse(updates?.recurrence ?? "{}")).toMatchObject({ byWeekDay: [2] });
  });

  it("refuses to drop a monthly event where its moved series would not land", async () => {
    const monthly = {
      id: "series-1",
      start: "2026-02-15T09:00:00.000Z",
      end: "2026-02-15T09:30:00.000Z",
      recurrence: JSON.stringify({ frequency: "monthly", interval: 1 }),
    };
    api.getEvent.mockResolvedValue(monthly as never);
    const march = {
      ...occurrence,
      id: "series-1_2026-03-15T09:00:00.000Z",
      start: new Date("2026-03-15T09:00:00.000Z"),
      end: new Date("2026-03-15T09:30:00.000Z"),
    };
    const drop = (day: string) =>
      persistRecurringEventEdit({
        event: march,
        scope: "all",
        updates: { start: `${day}T09:00:00.000Z`, end: `${day}T09:30:00.000Z` },
      });

    await expect(drop("2026-04-01")).rejects.toThrow("can't all move that way");
    expect(api.editRecurringEvent).not.toHaveBeenCalled();
    await drop("2026-03-20");
    expect(api.editRecurringEvent.mock.calls[0]?.[1].updates.start).toBe("2026-02-20T09:00:00.000Z");
  });

  it("refuses a move that not every named day can make, and changes nothing", async () => {
    api.getEvent.mockResolvedValue(biweeklySeries as never);
    await expect(
      persistRecurringEventEdit({
        event: occurrence,
        scope: "all",
        updates: { ...moveUpdates, start: "2026-06-11T09:00:00.000Z", end: "2026-06-11T09:30:00.000Z" },
      }),
    ).rejects.toThrow("can't all move that way");
    expect(api.editRecurringEvent).not.toHaveBeenCalled();
  });

  it("updates an already detached occurrence in place for this event only", async () => {
    const detached = {
      ...occurrence,
      id: "exception-1",
      isRecurringInstance: false,
    };

    await persistRecurringEventEdit({
      event: detached,
      scope: "this_only",
      updates: moveUpdates,
    });

    expect(api.updateEvent).toHaveBeenCalledWith("exception-1", moveUpdates);
    expect(api.editRecurringEvent).not.toHaveBeenCalled();
  });
});

describe("persistRecurringEventDelete", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    api.deleteRecurringEvent.mockResolvedValue({ success: true, message: "", deletedEventId: "series-1", action: "delete_all" });
    api.deleteEvent.mockResolvedValue({ success: true, message: "", trashId: "trash-1" });
  });

  it.each([
    ["this_only", "2026-06-08T09:00:00.000Z"],
    ["this_and_future", "2026-06-08T09:00:00.000Z"],
    ["all", undefined],
  ] as const)("deletes with the %s scope", async (scope, occurrenceDate) => {
    await persistRecurringEventDelete({ event: occurrence, scope });

    expect(api.deleteRecurringEvent).toHaveBeenCalledWith(
      "series-1",
      scope,
      occurrenceDate,
    );
  });

  it("deletes a detached occurrence row for this event only", async () => {
    await expect(
      persistRecurringEventDelete({
        event: { ...occurrence, id: "exception-1", isRecurringInstance: false },
        scope: "this_only",
      }),
    ).resolves.toBe("trash-1");

    expect(api.deleteEvent).toHaveBeenCalledWith("exception-1");
    expect(api.deleteRecurringEvent).not.toHaveBeenCalled();
  });
});
