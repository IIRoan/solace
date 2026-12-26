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
    api.getEvent.mockResolvedValue({ id: "series-1", start: "2026-06-01T09:00:00.000Z" } as never);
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
      timezone: "Europe/Amsterdam",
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
      timezone: "Europe/Amsterdam",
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
    const recurrence = JSON.stringify({ frequency: "weekly", interval: 1, byWeekDay: [1] });
    api.getEvent.mockResolvedValue({ id: "series-1", start: "2026-06-01T09:00:00.000Z", recurrence } as never);
    await persistRecurringEventEdit({
      event: { ...occurrence, recurrence },
      scope: "this_and_future",
      updates: { start: "2026-06-09T09:00:00.000Z", end: "2026-06-09T09:30:00.000Z" },
    });
    const { updates } = api.editRecurringEvent.mock.calls[0]?.[1] ?? {};
    expect(JSON.parse(updates?.recurrence ?? "{}")).toMatchObject({ byWeekDay: [2] });
  });

  describe("on a device that still has the rule from before another one ended the series", () => {
    const loaded = { frequency: "weekly", interval: 1, byWeekDay: [1] };
    const ended = { ...loaded, until: "2026-06-28T09:00:00.000Z" };
    const event = { ...occurrence, recurrence: JSON.stringify(loaded) };
    const saved = async (scope: "this_and_future" | "all", updates: object) => {
      await persistRecurringEventEdit({ event, scope, updates: { recurrence: JSON.stringify(loaded), ...updates }, newEventId: "half" });
      const rule = api.editRecurringEvent.mock.calls[0]?.[1].updates.recurrence;
      return rule === undefined ? undefined : JSON.parse(rule);
    };
    const stored = (rule: object) =>
      api.getEvent.mockResolvedValue({ id: "series-1", start: "2026-06-01T09:00:00.000Z", end: "2026-06-01T09:30:00.000Z", recurrence: JSON.stringify(rule) } as never);

    it.each(["this_and_future", "all"] as const)("keeps that end when %s get another title or day", async (scope) => {
      stored(ended);
      await expect(saved(scope, { title: "Renamed" })).resolves.toBeUndefined();
      api.editRecurringEvent.mockClear();
      const tuesday = { start: "2026-06-09T09:00:00.000Z", end: "2026-06-09T09:30:00.000Z" };
      await expect(saved(scope, tuesday)).resolves.toEqual({ ...ended, byWeekDay: [2], until: "2026-06-29T09:00:00.000Z" });
    });

    it("saves a rule that was chosen as it was chosen", async () => {
      stored(ended);
      const chosen = { ...loaded, interval: 2 };
      await expect(saved("this_and_future", { recurrence: JSON.stringify(chosen) })).resolves.toEqual(chosen);
    });

    it("never gives the half the end an earlier try gave the series", async () => {
      stored({ ...loaded, until: "2026-06-07T09:00:00.000Z" });
      const tuesday = { start: "2026-06-09T09:00:00.000Z", end: "2026-06-09T09:30:00.000Z" };
      await expect(saved("this_and_future", tuesday)).resolves.toEqual({ ...loaded, byWeekDay: [2] });
    });

    it.each(["this_and_future", "all"] as const)("reads the series again when %s are changed from its first occurrence", async (scope) => {
      stored(ended);
      const first = { ...event, id: "series-1", parentEventId: null, start: new Date("2026-06-01T09:00:00.000Z") } as CalendarEvent;
      await persistRecurringEventEdit({ event: first, scope, updates: { start: "2026-06-02T09:00:00.000Z", end: "2026-06-02T09:30:00.000Z" } });
      const rule = api.editRecurringEvent.mock.calls[0]?.[1].updates.recurrence;
      expect(JSON.parse(rule ?? "{}")).toMatchObject({ until: "2026-06-29T09:00:00.000Z" });
    });
  });

  it("changes the series itself for this and following events from its first occurrence", async () => {
    const recurrence = JSON.stringify({ frequency: "weekly", interval: 1, count: 5 });
    const first = { ...occurrence, id: "series-1", parentEventId: null, recurrence, start: new Date("2026-06-01T09:00:00.000Z"), end: new Date("2026-06-01T09:30:00.000Z") };
    api.getEvent.mockResolvedValue(first as never);
    await persistRecurringEventEdit({
      event: first,
      scope: "this_and_future",
      updates: { start: "2026-06-01T10:00:00.000Z", end: "2026-06-01T10:30:00.000Z" },
      newEventId: "half",
    });
    expect(api.editRecurringEvent).toHaveBeenCalledWith("series-1", {
      editScope: "all",
      updates: { start: "2026-06-01T10:00:00.000Z", end: "2026-06-01T10:30:00.000Z" },
    });
  });

  it("sends a split again when an earlier try already replaced the series", async () => {
    api.getEvent.mockRejectedValue(Object.assign(new Error("Event not found"), { code: "EVENT_NOT_FOUND", statusCode: 404 }));
    const edit = { event: occurrence, scope: "this_and_future" as const, updates: { title: "Renamed" } };
    await persistRecurringEventEdit({ ...edit, newEventId: "half" });
    expect(api.editRecurringEvent.mock.calls[0]?.[1]).toMatchObject({ editScope: "this_and_future", newEventId: "half" });
    await expect(persistRecurringEventEdit(edit)).rejects.toThrow("Event not found");
  });

  it("takes the rule along to the zone an edit gives the series", async () => {
    // An all-day Monday made while the account was on UTC, saved again in Amsterdam.
    const recurrence = JSON.stringify({ frequency: "weekly", interval: 2, byWeekDay: [1, 3], timezone: "UTC" });
    const series = { ...occurrence, id: "series-1", parentEventId: null, recurrence, timezone: "UTC", allDay: true, start: new Date("2026-06-01T00:00:00.000Z"), end: new Date("2026-06-02T00:00:00.000Z") };
    api.getEvent.mockResolvedValue(series as never);
    await persistRecurringEventEdit({
      event: series,
      scope: "all",
      updates: { title: "Renamed", start: "2026-05-31T22:00:00.000Z", end: "2026-06-01T22:00:00.000Z", timezone: "Europe/Amsterdam" },
    });
    expect(JSON.parse(api.editRecurringEvent.mock.calls[0]?.[1].updates.recurrence ?? "{}")).toEqual({
      frequency: "weekly", interval: 2, byWeekDay: [1, 3], timezone: "Europe/Amsterdam",
    });
  });

  it("names the days of a rule changed in the form in the form's zone", async () => {
    const weekly = { frequency: "weekly", interval: 1, byWeekDay: [1] };
    const utc = { ...occurrence, id: "series-1", parentEventId: null, timezone: "UTC", recurrence: JSON.stringify({ ...weekly, timezone: "UTC" }) };
    const updates = { title: "Renamed", timezone: "Europe/Amsterdam", recurrence: JSON.stringify({ ...weekly, count: 10, timezone: "UTC" }) };
    const sentZone = async (start: string) => {
      const event = { ...utc, start: new Date(start) };
      api.getEvent.mockResolvedValue(event as never);
      await persistRecurringEventEdit({ event, scope: "all", updates });
      return JSON.parse(api.editRecurringEvent.mock.calls.at(-1)?.[1].updates.recurrence ?? "{}").timezone;
    };
    expect(await sentZone("2026-06-01T00:00:00.000Z")).toBe("Europe/Amsterdam");
    // Shown on Tuesday, so its Monday is still that of UTC and the server takes it along.
    expect(await sentZone("2026-06-01T23:00:00.000Z")).toBe("UTC");
  });

  it("saves the form's days again over a rule without a zone, for the whole series only", async () => {
    const stored = { frequency: "weekly", interval: 1, byWeekDay: [1] };
    const recurrence = JSON.stringify(stored);
    const [start, end] = ["2026-05-31T22:00:00.000Z", "2026-06-01T22:00:00.000Z"];
    const series = { ...occurrence, id: "series-1", parentEventId: null, recurrence, timezone: "Europe/Amsterdam", allDay: true, start: new Date(start), end: new Date(end) };
    api.getEvent.mockResolvedValue(series as never);
    const save = async (event: CalendarEvent, scope: "all" | "this_and_future", days: number) => {
      const later = (value: Date | string) => new Date(new Date(value).getTime() + days * 86_400_000).toISOString();
      await persistRecurringEventEdit({
        event,
        scope,
        updates: { start: later(event.start), end: later(event.end), timezone: "Europe/Amsterdam", recurrence: JSON.stringify({ ...stored, timezone: "Europe/Amsterdam" }) },
      });
      return api.editRecurringEvent.mock.calls.at(-1)?.[1].updates.recurrence;
    };
    expect(JSON.parse((await save(series, "all", 0)) ?? "{}")).toEqual({ ...stored, timezone: "Europe/Amsterdam" });
    expect(JSON.parse((await save(series, "all", 1)) ?? "{}")).toEqual({ ...stored, byWeekDay: [2], timezone: "Europe/Amsterdam" });
    const later = { ...series, id: "series-1_2026-06-08T22:00:00.000Z", parentEventId: "series-1", start: new Date("2026-06-08T22:00:00.000Z"), end: new Date("2026-06-09T22:00:00.000Z") };
    expect(await save(later, "this_and_future", 0)).toBeUndefined();
  });

  it("moves the series no further when it is saved again after a lost answer", async () => {
    const recurrence = JSON.stringify({ frequency: "weekly", interval: 1, byWeekDay: [1], timezone: "Europe/Amsterdam" });
    const event = { ...occurrence, id: "series-1", parentEventId: null, recurrence, timezone: "Europe/Amsterdam", start: new Date("2026-06-01T09:00:00.000Z"), end: new Date("2026-06-01T09:30:00.000Z") };
    const updates = { start: "2026-06-02T10:00:00.000Z", end: "2026-06-02T10:30:00.000Z", recurrence };
    let row: Record<string, unknown> = { ...event };
    api.getEvent.mockImplementation(async () => row as never);
    api.editRecurringEvent.mockImplementationOnce(async (_id, request) => {
      row = { ...row, ...request.updates };
      throw new Error("Network request failed");
    });
    await expect(persistRecurringEventEdit({ event, scope: "all", updates })).rejects.toThrow("Network");
    await persistRecurringEventEdit({ event, scope: "all", updates });
    row = { ...row, ...api.editRecurringEvent.mock.calls.at(-1)?.[1].updates };
    expect(row).toMatchObject({ start: updates.start, end: updates.end });
    expect(JSON.parse(String(row.recurrence)).byWeekDay).toEqual([2]);
  });

  it("splits a monthly series on the days it had, counted from its own start", async () => {
    const recurrence = JSON.stringify({ frequency: "monthly", interval: 1, until: "2027-03-28T23:59:59.000Z" });
    api.getEvent.mockResolvedValue({ id: "series-1", start: "2027-01-31T09:00:00.000Z", recurrence } as never);
    await persistRecurringEventEdit({
      event: { ...occurrence, id: "series-1_2027-02-28T09:00:00.000Z", recurrence, start: new Date("2027-02-28T09:00:00.000Z") },
      scope: "this_and_future",
      updates: { title: "Renamed" },
    });
    const { updates } = api.editRecurringEvent.mock.calls[0]?.[1] ?? {};
    expect(JSON.parse(updates?.recurrence ?? "{}")).toEqual({ ...JSON.parse(recurrence), byMonthDay: [31] });
  });

  describe("from an occurrence with a row of its own", () => {
    // Moved by itself from Monday 8 to Wednesday 10 June.
    const own = { ...occurrence, id: "exception-1", isRecurringInstance: false, start: new Date("2026-06-10T14:00:00.000Z"), end: new Date("2026-06-10T14:30:00.000Z") };
    const series = {
      id: "series-1",
      start: "2026-06-01T09:00:00.000Z",
      recurrence: JSON.stringify({ frequency: "weekly", interval: 1, byWeekDay: [1] }),
      recurrenceExceptions: [{ exceptionDate: "2026-06-08T09:00:00.000Z", modifiedEventId: "exception-1", type: "modified" }],
    };
    const place = { occurrenceDate: "2026-06-08T09:00:00.000Z", detachedEventId: "exception-1" };
    const dropped = { start: "2026-06-11T14:00:00.000Z", end: "2026-06-11T14:30:00.000Z" };

    it("splits the series at its original date and lets the new half replace the row", async () => {
      api.getEvent.mockResolvedValue(series as never);
      await persistRecurringEventEdit({ event: own, scope: "this_and_future", updates: dropped, newEventId: "half" });
      expect(api.editRecurringEvent).toHaveBeenCalledWith("series-1", {
        editScope: "this_and_future",
        ...place,
        newEventId: "half",
        updates: { ...dropped, recurrence: '{"frequency":"weekly","interval":1,"byWeekDay":[4]}' },
      });
    });

    it("leaves the rule of the half alone when an earlier try already made it", async () => {
      api.getEvent.mockResolvedValue({ ...series, start: "2026-05-31T09:00:00.000Z", recurrence: '{"frequency":"monthly","interval":1,"until":"2026-06-07T09:00:00.000Z"}', recurrenceExceptions: [] } as never);
      await persistRecurringEventEdit({ event: own, scope: "this_and_future", updates: dropped, newEventId: "half" });
      expect(api.editRecurringEvent.mock.calls[0]?.[1]).toMatchObject({ detachedEventId: "exception-1", updates: dropped });
      expect(api.editRecurringEvent.mock.calls[0]?.[1].updates.recurrence).toBeUndefined();
    });

    it.each(["this_and_future", "all"] as const)("keeps the series repeating when a form without a rule changes the title for %s", async (scope) => {
      api.getEvent.mockResolvedValue(series as never);
      await persistRecurringEventEdit({ event: own, scope, updates: { title: "Sync", recurrence: "" }, newEventId: "half" });
      expect(api.editRecurringEvent.mock.calls[0]?.[1].updates).not.toHaveProperty("recurrence", "");
    });

    it("deletes it with those that follow its original date", async () => {
      api.getEvent.mockResolvedValue(series as never);
      api.deleteRecurringEvent.mockResolvedValue({ success: true } as never);
      await persistRecurringEventDelete({ event: own, scope: "this_and_future" });
      expect(api.deleteRecurringEvent).toHaveBeenCalledWith("series-1", "this_and_future", place.occurrenceDate, { detachedEventId: "exception-1" });
    });

    it("deletes nothing by the day it is shown on once its series no longer names it", async () => {
      api.getEvent.mockResolvedValue({ ...series, recurrenceExceptions: [] } as never);
      await expect(persistRecurringEventDelete({ event: own, scope: "this_and_future" })).rejects.toThrow("This event was just changed. Open it again and retry.");
      expect(api.deleteRecurringEvent).not.toHaveBeenCalled();
    });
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

describe("undoing a move of a repeating event", () => {
  const updatedAt = new Date("2026-06-01T08:01:00.000Z");
  const expectedUpdatedAt = updatedAt.toISOString();
  const back = { start: "2026-06-08T09:00:00.000Z", end: "2026-06-08T09:30:00.000Z" };
  const row = { ...occurrence, id: "exception-1", isRecurringInstance: false, start: new Date(moveUpdates.start), end: new Date(moveUpdates.end), updatedAt };

  beforeEach(() => {
    jest.clearAllMocks();
    api.editRecurringEvent.mockResolvedValue({ id: "result" } as never);
    api.updateEvent.mockResolvedValue({ id: "result" } as never);
  });

  it("gives an occurrence the move made a row for back to its series", async () => {
    await expect(
      persistRecurringEventEdit({ event: row, scope: "this_only", updates: back, undoes: { event: occurrence, saved: row } }),
    ).resolves.toBe(occurrence);
    expect(api.deleteRecurringEvent).toHaveBeenCalledWith("series-1", "this_only", "2026-06-08T09:00:00.000Z", {
      detachedEventId: "exception-1",
      expectedUpdatedAt,
    });
    expect(api.updateEvent).not.toHaveBeenCalled();
  });

  it("keeps the row of an occurrence that had one before the move", async () => {
    const event = { ...row, start: occurrence.start, end: occurrence.end };
    await persistRecurringEventEdit({ event: row, scope: "this_only", updates: back, undoes: { event, saved: row } });
    expect(api.updateEvent).toHaveBeenCalledWith("exception-1", back);
    expect(api.deleteRecurringEvent).not.toHaveBeenCalled();
  });

  const monthly = (fields: object) => JSON.stringify({ frequency: "monthly", interval: 1, ...fields });
  /** Moves the 31 January of a monthly series to 1 February, then back. */
  const undoMonthly = async (stored: string, before: string) => {
    const january = { ...occurrence, id: "series-1", parentEventId: null, isRecurringInstance: false, recurrence: before, start: new Date("2027-01-31T09:00:00.000Z"), end: new Date("2027-01-31T10:00:00.000Z") };
    const saved = { ...january, recurrence: stored, start: new Date("2027-02-01T09:00:00.000Z"), end: new Date("2027-02-01T10:00:00.000Z"), updatedAt, ruleBefore: before };
    const updates = { start: january.start.toISOString(), end: january.end.toISOString() };
    api.getEvent.mockResolvedValueOnce(saved);
    await persistRecurringEventEdit({ event: saved, scope: "all", updates, undoes: { event: january, saved } });
    return api.editRecurringEvent.mock.calls[0]![1];
  };

  it("names the version it was made for and puts the exact rule back", async () => {
    const before = monthly({ byMonthDay: [31], until: "2027-02-28T23:59:59.000Z" });
    const stored = monthly({ byMonthDay: [1], until: "2027-03-01T23:59:59.000Z" });
    await expect(undoMonthly(stored, before)).resolves.toEqual({
      editScope: "all",
      expectedUpdatedAt,
      updates: { start: "2027-01-31T09:00:00.000Z", end: "2027-01-31T10:00:00.000Z", recurrence: before },
    });
  });

  it("puts the exact rule back after a move made on an occurrence with a row of its own", async () => {
    const before = monthly({ byMonthDay: [31] });
    const february = { ...occurrence, id: "series-1", parentEventId: null, isRecurringInstance: false, recurrence: before, start: new Date("2027-02-28T09:00:00.000Z"), end: new Date("2027-02-28T10:00:00.000Z") };
    const own = { ...occurrence, id: "exception-1", isRecurringInstance: false, recurrence: null, start: new Date("2027-03-31T12:00:00.000Z"), end: new Date("2027-03-31T13:00:00.000Z") };
    const forth = { start: "2027-04-01T12:00:00.000Z", end: "2027-04-01T13:00:00.000Z" };
    api.getEvent.mockResolvedValueOnce(february as never);
    api.editRecurringEvent.mockImplementation(async (_id, { updates }) => ({ ...february, ...updates, updatedAt }) as never);
    const saved = await persistRecurringEventEdit({ event: own, scope: "all", updates: forth });
    expect(saved.recurrence).toBe(monthly({ byMonthDay: [1] }));

    api.getEvent.mockResolvedValueOnce(saved);
    const updates = { start: own.start.toISOString(), end: own.end.toISOString() };
    const moved = { ...own, start: new Date(forth.start), end: new Date(forth.end) };
    await persistRecurringEventEdit({ event: moved, scope: "all", updates, undoes: { event: own, saved } });
    expect(api.editRecurringEvent.mock.calls[1]![1]).toMatchObject({
      expectedUpdatedAt,
      updates: { start: "2027-02-28T09:00:00.000Z", end: "2027-02-28T10:00:00.000Z", recurrence: before },
    });
  });

  it("never puts a rule back that the move did not start from", async () => {
    const { updates } = await undoMonthly(monthly({ interval: 2 }), monthly({}));
    expect(updates.recurrence).toBeUndefined();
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
