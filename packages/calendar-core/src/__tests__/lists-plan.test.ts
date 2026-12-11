import type { ListItemContent } from "../lists";
import type { ListShareView } from "../lists-share";
import {
  listDateEventChanges,
  listDateShared,
  listPlanCalendarId,
  listPlanDraft,
  listPlanEvent,
  listPlanLabel,
  listPlanRange,
  listPlanWording,
  withListPlanned,
} from "../lists-plan";
import type { Calendar } from "../types";

const TZ = "Europe/Amsterdam";
const date: ListItemContent = { v: 1, kind: "date", stage: "idea", title: "Picnic in the park", links: [], ingredients: [], steps: [], place: { name: "Vondelpark" } };

function calendar(id: string, extra: Partial<Calendar> = {}): Calendar {
  const at = new Date("2026-12-01T00:00:00.000Z");
  return {
    id,
    name: id,
    color: "blue",
    kind: "owned",
    isPublic: false,
    isVisible: true,
    isDefault: false,
    isSyncOnly: false,
    userId: "u",
    createdAt: at,
    updatedAt: at,
    ...extra,
  };
}

describe("planning a date", () => {
  it("opens on this evening until a day is planned, then on that day", () => {
    const fresh = listPlanDraft(undefined, TZ, new Date("2026-12-11T10:00:00.000Z"));
    expect([fresh.day.getDate(), fresh.start, fresh.end]).toEqual([11, "19:00", "21:00"]);

    const planned = listPlanDraft({ start: "2026-12-19T17:30:00.000Z", end: "2026-12-19T20:00:00.000Z" }, TZ);
    expect([planned.day.getDate(), planned.start, planned.end]).toEqual([19, "18:30", "21:00"]);
  });

  it("names the instants in the account's time zone and puts an end before the start on the next day", () => {
    const day = new Date(2026, 11, 19);
    expect(listPlanRange({ day, start: "19:00", end: "21:00" }, TZ)).toEqual({
      start: "2026-12-19T18:00:00.000Z",
      end: "2026-12-19T20:00:00.000Z",
    });
    expect(listPlanRange({ day, start: "22:00", end: "01:00" }, TZ).end).toBe("2026-12-20T00:00:00.000Z");
  });

  it("labels the planned day and time", () => {
    const label = listPlanLabel({ start: "2026-12-19T18:00:00.000Z", end: "2026-12-19T20:00:00.000Z" }, TZ, "24h");
    expect(label.day).toBe("Sat, Dec 19");
    expect(label.time).toContain("19:00");
  });

  it("puts the event in the default calendar, else the account's first own one", () => {
    const staging = calendar("invites", { name: "Invitations", isVisible: false });
    const feed = calendar("feed", { kind: "subscribed" });
    expect(listPlanCalendarId([feed, calendar("a"), calendar("b")], "b")).toBe("b");
    expect(listPlanCalendarId([staging, calendar("a"), calendar("b", { isDefault: true })], "gone")).toBe("b");
    expect(listPlanCalendarId([staging, feed, calendar("a")], null)).toBe("a");
    expect(listPlanCalendarId([staging, feed], null)).toBeNull();
  });

  it("makes an event with the idea's title and place", () => {
    const range = { start: "2026-12-19T18:00:00.000Z", end: "2026-12-19T20:00:00.000Z" };
    expect(listPlanEvent(date, range, "a", TZ)).toEqual({ title: date.title, ...range, timezone: TZ, calendarId: "a", location: "Vondelpark" });
    expect(listPlanEvent({ ...date, title: "x".repeat(300) }, range, "a", TZ).title).toHaveLength(255);
  });

  it("keeps the day the calendar holds on the date, and forgets it once the event is gone", () => {
    const planned = { start: "2026-12-19T18:00:00.000Z", end: "2026-12-19T20:00:00.000Z", id: "e".repeat(32) };
    expect(withListPlanned(date, planned)).toEqual({ ...date, planned });
    expect(withListPlanned({ ...date, planned }, null)).toEqual(date);
  });
});

describe("each account's own event for a planned date", () => {
  const day = { start: "2026-12-19T18:00:00.000Z", end: "2026-12-19T20:00:00.000Z" };
  const later = { start: "2026-12-20T18:00:00.000Z", end: "2026-12-20T20:00:00.000Z" };
  const plan = (id: string, range = day) => ({ content: { ...date, planned: { ...range, id: id.repeat(32) } } });

  it("makes one for a date the account has none for, moves one whose day changed and leaves the rest", () => {
    const changes = listDateEventChanges([plan("a"), plan("b", later), plan("c"), plan("a")], { ["b".repeat(32)]: day, ["c".repeat(32)]: day });
    expect(changes.add).toEqual([{ plan: "a".repeat(32), content: plan("a").content, range: day }]);
    expect(changes.move).toEqual([{ plan: "b".repeat(32), range: later }]);
    expect(changes.remove).toEqual([]);
  });

  it("removes one whose date is gone only once every idea opened, or when it was just cleared here", () => {
    const held = { ["a".repeat(32)]: day, ["b".repeat(32)]: day };
    expect(listDateEventChanges([plan("a")], held).remove).toEqual(["b".repeat(32)]);
    expect(listDateEventChanges([plan("a"), { content: null }], held).remove).toEqual([]);
    expect(listDateEventChanges([plan("a"), { content: null }], held, "b".repeat(32)).remove).toEqual(["b".repeat(32)]);
  });

  it("leaves a day planned before dates were shared to its one event", () => {
    expect(listDateEventChanges([{ content: { ...date, planned: day } }], {})).toEqual({ add: [], move: [], remove: [] });
  });
});

describe("a shared date's wording", () => {
  const member = (you: boolean) => ({ you, name: you ? "Ada" : "Grace", email: you ? "ada@solace.test" : "grace@solace.test" });
  const share = (members: ListShareView["members"]): ListShareView => ({
    id: "s".repeat(32),
    ended: false,
    members,
    key: null,
    sections: null,
    encryptedSettings: null,
    inviteLink: null,
  });

  it("names both calendars only once someone else has joined the date's list", () => {
    const shared = { shareId: "s".repeat(32) };
    expect(listDateShared(shared, share([member(true), member(false)]))).toBe(true);
    expect(listDateShared(shared, share([member(true)]))).toBe(false);
    expect(listDateShared({ shareId: null }, share([member(true), member(false)]))).toBe(false);
    expect(listDateShared(shared, null)).toBe(false);
    expect(listPlanWording(true).add).toBe("Add to both calendars");
    expect(listPlanWording(false).add).toBe("Add to calendar");
  });
});
