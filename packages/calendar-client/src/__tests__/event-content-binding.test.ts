import { beforeAll, describe, expect, it, jest } from "@jest/globals";
import { webcrypto } from "node:crypto";
import {
  CLIENT_ENTITY_ID_PATTERN,
  EVENT_CONTENT_UNAVAILABLE_MESSAGE,
  MAX_EVENT_CONTENT_LENGTH,
  type CalendarEvent,
  type CreateEventRequest,
  type UpdateEventRequest,
} from "@workspace/calendar-core";
import {
  NoopE2eeProvider,
  createE2eeModule,
  encryptEventContentRequest,
  encryptNameRequest,
  hydrateEncryptedName,
  openEncryptedEvent,
  openEncryptedEvents,
  parseEncryptedJsonPayload,
  type CryptoProvider,
  type E2eeSessionKeys,
  type EncryptedNameRecord,
} from "@workspace/e2ee";

import { CalendarApiService } from "../calendar-api-service";
import { HttpClient } from "../http-client";
import { spyOnRequests } from "./spy-on-requests";

// Node's webcrypto implements the subset of SubtleCrypto the module uses.
const e2ee = createE2eeModule(webcrypto as unknown as CryptoProvider);
let keys: E2eeSessionKeys;

beforeAll(async () => {
  keys = {
    accountKey: await e2ee.generateAccountKey(),
    blindIndexKey: await e2ee.generateBlindIndexKey(),
  };
});

/** Real AES-GCM sealing, with the bound marker in memory. */
class SessionProvider extends NoopE2eeProvider {
  bound = false;
  current = true;
  async hasActiveSession() {
    return true;
  }
  async captureSessionGuard() {
    return () => this.current;
  }
  async attachEventEncryptionShadow<T extends CreateEventRequest | UpdateEventRequest>(
    request: T,
    eventId: string,
  ) {
    return encryptEventContentRequest(e2ee, keys, request, eventId);
  }
  async decryptJson(encrypted: string, aad: string) {
    const payload = parseEncryptedJsonPayload(encrypted);
    return payload && e2ee.decryptJsonPayload(keys.accountKey, payload, aad).catch(() => null);
  }
  async encryptJson(value: unknown, aad: string) {
    return JSON.stringify(await e2ee.encryptJsonPayload(keys.accountKey, value, aad));
  }
  async refusesUnboundContent() {
    return this.bound;
  }
  async markEventContentBound() {
    this.bound = true;
  }
  async hydrateEncryptedCalendar<T extends EncryptedNameRecord>(calendar: T) {
    return hydrateEncryptedName(e2ee, keys, "calendar", calendar);
  }
  async hydrateEncryptedEvents(events: CalendarEvent[]) {
    return openEncryptedEvents(e2ee, keys, events, this.bound);
  }
  async hydrateEncryptedEvent(event: CalendarEvent) {
    return openEncryptedEvent(e2ee, keys, event, this.bound);
  }
}

function stored(overrides: Partial<CalendarEvent> & { id: string }) {
  return {
    title: "",
    encryptionState: "encrypted",
    calendarId: "cal-1",
    userId: "user-1",
    start: "2099-03-02T09:00:00.000Z",
    end: "2099-03-02T10:00:00.000Z",
    ...overrides,
  };
}

function setup(rows: Record<string, unknown> = {}) {
  const client = new HttpClient({ baseURL: "https://api.test", retries: 0 });
  const get = spyOnRequests(client, "get").mockImplementation(async (path: string) => {
    const id = decodeURIComponent(path.split("/").pop() ?? "");
    return rows[id] as never;
  });
  const post = spyOnRequests(client, "post").mockImplementation(async (_path: string, body: unknown) => {
    const { id, encryptedContent, encryptionKeyVersion } = body as Record<string, unknown>;
    return stored({ id: String(id), encryptedContent: String(encryptedContent), encryptionKeyVersion: Number(encryptionKeyVersion) }) as never;
  });
  const put = spyOnRequests(client, "put").mockImplementation(async (path: string) => {
    return rows[decodeURIComponent(path.split("/").pop() ?? "")] as never;
  });
  const provider = new SessionProvider();
  return { get, post, put, provider, service: new CalendarApiService(client, provider) };
}

async function sealed(id: string, title = "Therapy") {
  const wire = await encryptEventContentRequest(e2ee, keys, { title }, id);
  return { encryptedContent: wire.encryptedContent, encryptionKeyVersion: wire.encryptionKeyVersion };
}

describe("event content binding", () => {
  it("opens each series and calendar once without sharing occurrence dates or crossing row ids", async () => {
    const { get, service, provider } = setup();
    const calendars = await Promise.all(Array.from({ length: 5 }, async (_, i) => ({
      id: String(i),
      ...await encryptNameRequest(e2ee, keys, "calendar", { name: "Calendar " + i }),
    })));
    const events = (await Promise.all(Array.from({ length: 30 }, async (_, i) => {
      const row = await sealed(String(i), "Series " + i);
      return Array.from({ length: 10 }, (_, day) => {
        const start = new Date(Date.UTC(2026, 0, day + 1));
        return { ...stored({ id: i + "_" + start.toISOString(), ...row, start, end: new Date(start.getTime() + 60000) }), calendar: calendars[i % 5] };
      });
    }))).flat();
    get.mockResolvedValue({ events, calendars, categories: [] } as never);
    const names = jest.spyOn(provider, "hydrateEncryptedCalendar");
    const decrypt = jest.spyOn(webcrypto.subtle, "decrypt");
    try {
      const result = await service.getEvents(new Date(2026, 0, 1), new Date(2026, 1, 1));
      expect(decrypt).toHaveBeenCalledTimes(35);
      expect(names).toHaveBeenCalledTimes(5);
      expect(result.events).toHaveLength(300);
      result.events.forEach((event, i) => {
        const row = events[i];
        const series = Math.floor(i / 10);
        expect(event).toMatchObject({
          id: row?.id,
          start: row?.start,
          end: row?.end,
          title: "Series " + series,
          calendar: { name: "Calendar " + (series % 5) },
        });
      });
      const first = events[0];
      get.mockResolvedValue({ events: [first, { ...first, id: "another" }], calendars, categories: [] } as never);
      const copied = await service.getEvents(new Date(2026, 0, 1), new Date(2026, 1, 1));
      expect(copied.events[1]?.contentUnavailable).toBe(true);
    } finally {
      decrypt.mockRestore();
    }
  });

  it("creates an event under a proposed id its content is bound to", async () => {
    const { post, service } = setup();

    const created = await service.createEvent({
      title: "Therapy",
      start: "2099-03-02T09:00:00.000Z",
      end: "2099-03-02T10:00:00.000Z",
      calendarId: "cal-1",
    });

    const body = post.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body.id).toMatch(CLIENT_ENTITY_ID_PATTERN);
    expect(body.encryptionKeyVersion).toBe(2);
    expect(created).toMatchObject({ id: body.id, title: "Therapy" });
  });

  it("refuses the same ciphertext presented under another id", async () => {
    const { service } = setup({ moved: stored({ id: "moved", ...(await sealed("original")) }) });

    await expect(service.getEvent("moved")).resolves.toMatchObject({
      title: "Encrypted event",
      contentUnavailable: true,
    });
  });

  it("binds a time-only single-occurrence edit to a new child id with the series content", async () => {
    const { put, service } = setup({ series: stored({ id: "series", ...(await sealed("series")) }) });
    put.mockResolvedValue(stored({ id: "child" }) as never);

    await service.editRecurringEvent("series", {
      editScope: "this_only",
      occurrenceDate: "2099-03-09T09:00:00.000Z",
      updates: { start: "2099-03-09T14:00:00.000Z", end: "2099-03-09T15:00:00.000Z" },
    });

    const body = put.mock.calls[0]?.[1] as { newEventId: string; updates: CalendarEvent };
    expect(body.newEventId).toMatch(CLIENT_ENTITY_ID_PATTERN);
    const child = await openEncryptedEvent(e2ee, keys, stored({ ...body.updates, id: body.newEventId }), true);
    expect(child).toMatchObject({ title: "Therapy", start: "2099-03-09T14:00:00.000Z" });
  });

  it("gives a half that replaces an occurrence's own row the content of that row", async () => {
    const own = stored({ id: "own", ...(await sealed("own", "Therapy at home")) });
    const { put, service } = setup({ series: stored({ id: "series", ...(await sealed("series")) }), own });
    put.mockResolvedValue(stored({ id: "half" }) as never);

    await service.editRecurringEvent("series", {
      editScope: "this_and_future",
      occurrenceDate: "2099-03-09T09:00:00.000Z",
      detachedEventId: "own",
      updates: { start: "2099-03-09T14:00:00.000Z", end: "2099-03-09T15:00:00.000Z" },
    });

    const body = put.mock.calls[0]?.[1] as { newEventId: string; detachedEventId: string; updates: CalendarEvent };
    expect(body.detachedEventId).toBe("own");
    const half = await openEncryptedEvent(e2ee, keys, stored({ ...body.updates, id: body.newEventId }), true);
    expect(half).toMatchObject({ title: "Therapy at home" });
  });

  it("finishes a single-occurrence edit whose earlier try was stored but never answered", async () => {
    const conflict = { error: "Conflict", message: "Resource already exists", statusCode: 409 };
    const edit = {
      editScope: "this_only" as const,
      occurrenceDate: "2099-03-09T09:00:00.000Z",
      newEventId: "a".repeat(32),
      updates: { start: "2099-03-09T14:00:00.000Z", end: "2099-03-09T15:00:00.000Z" },
    };
    const series = stored({ id: "series", ...(await sealed("series")) });
    const child = stored({ id: edit.newEventId, ...(await sealed(edit.newEventId)) });

    const { put, service } = setup({ series, [edit.newEventId]: child });
    put.mockRejectedValueOnce(conflict);
    await expect(service.editRecurringEvent("series", edit)).resolves.toMatchObject({ id: edit.newEventId });
    expect(put.mock.calls.map(([path]) => path)).toEqual(["/api/recurring/event/series", `/api/events/${edit.newEventId}`]);

    // One occurrence never repeats by itself, although the editor sends the series' rule along.
    const rule = "FREQ=WEEKLY";
    for (const [editScope, sent] of [["this_only", undefined], ["this_and_future", rule]] as const) {
      const again = setup({ series, [edit.newEventId]: child });
      again.put.mockRejectedValueOnce(conflict);
      await again.service.editRecurringEvent("series", { ...edit, editScope, updates: { ...edit.updates, recurrence: rule } });
      expect((again.put.mock.calls.at(-1)?.[1] as { recurrence?: string }).recurrence).toBe(sent);
    }

    // That try also removed the row the half replaces, so its content is gone.
    const replaced = setup({ series, [edit.newEventId]: child });
    const { get } = replaced;
    const answer = get.getMockImplementation();
    get.mockImplementation(async (path: string) => {
      if (path.endsWith("own")) throw { error: "Validation", message: "Event not found", statusCode: 400 };
      return answer?.(path) as never;
    });
    await expect(
      replaced.service.editRecurringEvent("series", { ...edit, editScope: "this_and_future", detachedEventId: "own" }),
    ).resolves.toMatchObject({ id: edit.newEventId });

    // Without a row under its id, the conflict is about something else.
    const other = setup({ series });
    other.get.mockImplementation(async (path: string) => {
      if (path.endsWith("series")) return series as never;
      throw { error: "Validation", message: "Event not found", statusCode: 400 };
    });
    other.put.mockRejectedValue(conflict);
    await expect(other.service.editRecurringEvent("series", edit)).rejects.toEqual(conflict);
    expect(other.put).toHaveBeenCalledTimes(1);
  });

  it("binds an update of a generated occurrence to its series row", async () => {
    const occurrence = "series_2099-03-09T09:00:00.000Z";
    const { put, service } = setup({ [occurrence]: stored({ id: occurrence, ...(await sealed("series")) }) });
    put.mockResolvedValue(stored({ id: "series" }) as never);

    await service.updateEvent(occurrence, { title: "Physio" });

    const body = put.mock.calls[0]?.[1] as CalendarEvent;
    await expect(
      openEncryptedEvent(e2ee, keys, stored({ ...body, id: "series" }), true),
    ).resolves.toMatchObject({ title: "Physio" });
  });

  describe("guests", () => {
    const guest = { email: "guest@example.com", role: "attendee" as const };
    const planted = { email: "planted@example.net", role: "attendee" as const };
    const content = { title: "Therapy", description: "Notes", location: "Clinic", color: "rose", categoryId: "cat-1" };
    const attendees = [{ email: "boss@example.org" }];
    const seal = async (id: string) => {
      const wire = await encryptEventContentRequest(e2ee, keys, { ...content, attendees, participants: [{ ...guest, invite: true }] }, id);
      return stored({ id, encryptedContent: wire.encryptedContent, encryptionKeyVersion: wire.encryptionKeyVersion });
    };
    const opened = (id: string, body: unknown) => openEncryptedEvent(e2ee, keys, stored({ ...(body as CalendarEvent), id }), true);

    it.each([
      ["invites again those invited to the series", [guest], true, undefined],
      ["warns about guests only the server names", [planted], false, "guests_not_emailed"],
    ])("%s when an occurrence's earlier try was stored but never answered", async (_case, participants, isReadable, warning) => {
      const child = "b".repeat(32);
      const { put, service } = setup({ series: await seal("series"), [child]: await seal(child) });
      put.mockRejectedValueOnce({ error: "Conflict", message: "Resource already exists", statusCode: 409 });

      const saved = await service.editRecurringEvent("series", {
        editScope: "this_only",
        occurrenceDate: "2099-03-09T09:00:00.000Z",
        newEventId: child,
        updates: { ...content, participants },
      });

      expect(put.mock.calls.at(-1)?.[0]).toBe(`/api/events/${child}`);
      expect("invitationContent" in (put.mock.calls.at(-1)?.[1] as object)).toBe(isReadable);
      expect(saved.warnings?.map(({ code }) => code)).toEqual(warning ? [warning] : undefined);
    });

    it("saves an event the server added a guest to without a readable copy, keeping who was invited", async () => {
      const { put, service } = setup({ e1: await seal("e1") });

      await service.updateEvent("e1", { ...content, title: "Physio", participants: [guest, planted] });

      const body = put.mock.calls[0]?.[1];
      expect(body).not.toHaveProperty("invitationContent");
      expect(JSON.stringify(body)).not.toMatch(/Physio|Notes|Clinic|boss/);
      await expect(opened("e1", body)).resolves.toMatchObject({ title: "Physio", invited: [guest.email], attendees });
    });

    it("invites every guest of a new event, including one the editor opened with", async () => {
      const { post, service } = setup();

      await service.createEvent({ title: "Lunch", start: "2099-03-02T09:00:00.000Z", end: "2099-03-02T10:00:00.000Z", calendarId: "cal-1", participants: [guest] });

      expect(post.mock.calls[0]?.[1]).toMatchObject({ invitationContent: { invitees: [guest.email], title: "Lunch" }, participants: [guest] });
    });

    it("releases the stored text when an edit only adds a guest", async () => {
      const { put, service } = setup({ e1: await seal("e1") });

      await service.updateEvent("e1", { participants: [guest, { email: "new@example.com", invite: true }] });

      const body = put.mock.calls[0]?.[1] as Record<string, unknown>;
      expect(body.invitationContent).toEqual({ invitees: ["new@example.com"], title: "Therapy", description: "Notes", location: "Clinic" });
      expect(body.participants).toEqual([guest, { email: "new@example.com" }]);
      await expect(opened("e1", body)).resolves.toMatchObject({ invited: [guest.email, "new@example.com"] });
    });

    it.each([
      ["guests invited to the series", guest, true],
      ["a guest only the server names", planted, false],
    ])("splits off an occurrence with a readable copy only for %s", async (_label, person, released) => {
      const { put, service } = setup({ series: await seal("series") });
      put.mockResolvedValue(stored({ id: "child" }) as never);

      const edited = await service.editRecurringEvent("series", {
        editScope: "this_only",
        occurrenceDate: "2099-03-09T09:00:00.000Z",
        updates: { ...content, participants: [person] },
      });

      const body = put.mock.calls[0]?.[1] as { newEventId: string; updates: Record<string, unknown> };
      expect(Boolean(body.updates.invitationContent)).toBe(released);
      expect(body.updates.participants).toEqual([person]);
      await expect(opened(body.newEventId, body.updates)).resolves.toMatchObject({ attendees, ...(released ? { invited: [guest.email] } : {}) });
      expect(edited.warnings?.map(({ code }) => code)).toEqual(released ? undefined : ["guests_not_emailed"]);
    });

    it("names only the invited guests of a split-off occurrence and says that the others got no email", async () => {
      const { put, service } = setup({ series: await seal("series") });
      put.mockResolvedValue(stored({ id: "child" }) as never);

      const edited = await service.editRecurringEvent("series", {
        editScope: "this_only",
        occurrenceDate: "2099-03-09T09:00:00.000Z",
        updates: { ...content, participants: [guest, planted] },
      });

      const body = put.mock.calls[0]?.[1] as { updates: Record<string, unknown> };
      expect(body.updates.invitationContent).toMatchObject({ invitees: [guest.email] });
      expect(body.updates.participants).toEqual([guest, planted]);
      expect(edited.warnings).toEqual([{ code: "guests_not_emailed", message: expect.stringMatching(/^Some guests weren’t emailed/) }]);
    });

    it.each([
      ["this_only", [guest], ["guests_not_emailed"]],
      ["this_and_future", [guest], ["guests_not_emailed"]],
      ["this_and_future", [], undefined],
    ] as const)("says that a change of only the times (%s) left the guests it copied without an email", async (editScope, people, codes) => {
      const { put, service } = setup({ series: await seal("series") });
      const organizer = { email: "owner@solace.test", role: "organizer" as const };
      put.mockResolvedValue({ ...stored({ id: "child" }), participants: [organizer, ...people] } as never);

      const moved = await service.editRecurringEvent("series", {
        editScope,
        occurrenceDate: "2099-03-09T09:00:00.000Z",
        updates: { start: "2099-03-09T14:00:00.000Z", end: "2099-03-09T15:00:00.000Z" },
      });

      expect(moved.warnings?.map(({ code }) => code)).toEqual(codes);
    });
  });

  it("never seals the placeholder of an event that did not open over its content", async () => {
    const { put, service } = setup({ e1: stored({ id: "e1", ...(await sealed("elsewhere")) }) });

    await expect(service.updateEvent("e1", { color: "rose" })).rejects.toMatchObject({
      message: EVENT_CONTENT_UNAVAILABLE_MESSAGE,
    });
    expect(put).not.toHaveBeenCalled();
  });

  it("re-seals unbound content bound to its id, and never re-seals a placeholder", async () => {
    const legacy = JSON.stringify(await e2ee.encryptJsonPayload(keys.accountKey, { title: "Gym" }, "event-content:v1"));
    const { post, service } = setup({
      e1: stored({ id: "e1", encryptedContent: legacy, encryptionKeyVersion: 1 }),
      e2: stored({ id: "e2", ...(await sealed("elsewhere")) }),
    });

    await expect(service.resealEventAttributes("e1")).resolves.toBe(true);
    const body = post.mock.calls[0]?.[1] as { encryptedContent: string; encryptionKeyVersion: number; expectedEncryptedContent: string };
    expect(body).toMatchObject({ encryptionKeyVersion: 2, expectedEncryptedContent: legacy });
    await expect(
      openEncryptedEvent(e2ee, keys, stored({ id: "e1", ...body }), true),
    ).resolves.toMatchObject({ title: "Gym" });

    await expect(service.resealEventAttributes("e2")).resolves.toBe(false);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("sends no re-seal and no marker once another account took over", async () => {
    const { get, post, put, provider, service } = setup({ e1: stored({ id: "e1", ...(await sealed("e1")) }) });
    const isCurrent = await service.captureSessionGuard();
    get.mockImplementationOnce(async () => {
      provider.current = false;
      return stored({ id: "e1", ...(await sealed("e1")) }) as never;
    });

    await service.resealEventAttributes("e1");
    const [, , options] = post.mock.calls[0] ?? [];
    expect((options as { isCurrent: () => boolean }).isCurrent()).toBe(false);

    await service.markEventContentBound(isCurrent);
    expect(provider.bound).toBe(false);
    expect(put).not.toHaveBeenCalled();
  });

  it("opens a trashed and restored bound event, which keeps its id and ciphertext", async () => {
    const content = await sealed("e1");
    const { get, post, service } = setup();
    get.mockResolvedValue({
      events: [{ id: "trash-1", eventId: "e1", calendarId: "cal-1", calendarMissing: false, title: "", ...content,
        encryptionState: "encrypted", start: "2099-03-02T09:00:00.000Z", end: "2099-03-02T10:00:00.000Z",
        allDay: false, timezone: "UTC", recurrence: null, trashedAt: "2099-01-01T00:00:00.000Z", purgeAt: "2099-01-31T00:00:00.000Z" }],
    } as never);
    post.mockResolvedValue(stored({ id: "e1", ...content, calendarId: "default" }) as never);

    await expect(service.listTrashedEvents()).resolves.toMatchObject([{ eventId: "e1", title: "Therapy" }]);
    await expect(service.restoreTrashedEvent("trash-1")).resolves.toMatchObject({ id: "e1", title: "Therapy" });
  });

  it("opens unbound content until the account is marked bound, then shows it as unavailable", async () => {
    const legacy = stored({
      id: "e1",
      encryptedContent: JSON.stringify(await e2ee.encryptJsonPayload(keys.accountKey, { title: "Gym" }, "event-content:v1")),
      encryptionKeyVersion: 1,
    });
    const { provider, service } = setup({ e1: legacy });

    await expect(service.getEvent("e1")).resolves.toMatchObject({ title: "Gym" });
    provider.bound = true;
    await expect(service.getEvent("e1")).resolves.toMatchObject({ contentUnavailable: true });
  });

  it("binds a mailed invitation to its existing copy, or to a new id for a new copy", async () => {
    const ics = [
      "BEGIN:VCALENDAR", "VERSION:2.0", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:uid-1",
      "DTSTART:20990302T090000Z", "DTEND:20990302T100000Z", "SUMMARY:Planning",
      "ORGANIZER:mailto:organizer@example.com", "ATTENDEE:mailto:me@example.com",
      "END:VEVENT", "END:VCALENDAR", "",
    ].join("\r\n");
    const { get, post, service } = setup();
    post.mockResolvedValue({ errors: [] } as never);
    const sent = () => (post.mock.calls.at(-1)?.[1] as { encryption: Array<{ eventId: string; encryptedContent: string }> }).encryption[0];

    get.mockResolvedValue({ event: stored({ id: "staged", title: "Planning", encryptionState: "plaintext" }) } as never);
    await service.importInvitationIcs(ics);
    expect(sent()?.eventId).toBe("staged");

    get.mockResolvedValue({ event: null } as never);
    await service.importInvitationIcs(ics);
    const entry = sent();
    expect(entry?.eventId).toMatch(CLIENT_ENTITY_ID_PATTERN);
    await expect(
      openEncryptedEvent(e2ee, keys, stored({ id: entry?.eventId ?? "", encryptedContent: entry?.encryptedContent, encryptionKeyVersion: 2 }), true),
    ).resolves.toMatchObject({ title: "Planning" });
  });

  it("seals a mailed series and each date moved in it under the ids they are filed under", async () => {
    const event = (...lines: string[]) => ["BEGIN:VEVENT", "UID:uid-1", ...lines, "END:VEVENT"];
    const ics = [
      "BEGIN:VCALENDAR", "METHOD:REQUEST",
      ...event("DTSTART:20990302T090000Z", "RRULE:FREQ=WEEKLY", "SUMMARY:Weekly"),
      ...event("RECURRENCE-ID:20990309T090000Z", "DTSTART:20990310T090000Z", "SUMMARY:Moved"),
      "END:VCALENDAR", "",
    ].join("\r\n");
    const { get, post, service } = setup();
    get.mockResolvedValue({ event: null } as never);
    post.mockResolvedValue({ errors: [] } as never);
    await service.importInvitationIcs(ics, { status: "accepted" });
    const { encryption } = post.mock.calls[0]?.[1] as { encryption: Array<{ externalId: string; eventId: string; encryptedContent: string }> };
    const opened = await Promise.all(encryption.map(async (entry) => [
      entry.externalId,
      (await openEncryptedEvent(e2ee, keys, stored({ id: entry.eventId, encryptedContent: entry.encryptedContent, encryptionKeyVersion: 2 }), true)).title,
    ]));
    expect(opened).toEqual([["uid-1", "Weekly"], ["uid-1::RECURRENCE::2099-03-09T09:00:00.000Z", "Moved"]]);
  });

  it("keeps the reader's colour and category when an answer seals the mail's new text", async () => {
    const ics = [
      "BEGIN:VCALENDAR", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:uid-1", "DTSTART:20990302T090000Z", "SUMMARY:Retro", "END:VEVENT", "END:VCALENDAR", "",
    ].join("\r\n");
    const { get, post, service } = setup();
    const { encryptedContent } = await encryptEventContentRequest(e2ee, keys, { title: "Planning", color: "red", categoryId: "cat-1" }, "copy");
    get.mockResolvedValue({ event: stored({ id: "copy", encryptedContent, encryptionKeyVersion: 2 }) } as never);
    post.mockResolvedValue({ errors: [] } as never);
    await service.importInvitationIcs(ics, { status: "accepted" });
    const [entry] = (post.mock.calls[0]?.[1] as { encryption: Array<{ eventId: string; encryptedContent: string }> }).encryption;
    await expect(
      openEncryptedEvent(e2ee, keys, stored({ id: "copy", encryptedContent: entry?.encryptedContent, encryptionKeyVersion: 2 }), true),
    ).resolves.toMatchObject({ title: "Retro", color: "red", categoryId: "cat-1" });
  });

  it("leaves an invitation readable when its sealed content is longer than the API takes", async () => {
    const description = "x".repeat(MAX_EVENT_CONTENT_LENGTH);
    const ics = [
      "BEGIN:VCALENDAR", "VERSION:2.0", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:uid-long",
      "DTSTART:20990302T090000Z", "DTEND:20990302T100000Z", "SUMMARY:Planning", `DESCRIPTION:${description}`,
      "ORGANIZER:mailto:organizer@example.com", "ATTENDEE:mailto:me@example.com",
      "END:VEVENT", "END:VCALENDAR", "",
    ].join("\r\n");
    const { get, post, service } = setup();
    get.mockResolvedValue({ event: null } as never);
    post.mockResolvedValue({ errors: [] } as never);

    await service.importInvitationIcs(ics);
    expect(post.mock.calls[0]?.[1]).not.toHaveProperty("encryption");

    const staged = stored({ id: "staged", title: "Planning", description, externalId: "uid-long", encryptionState: "plaintext" });
    await expect(service.sealEventEncryption(staged)).resolves.toBeNull();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("learns from the sealed preference that another device bound every event", async () => {
    const { get, provider, service } = setup();
    jest.spyOn(provider, "decryptJson").mockResolvedValue({ eventContentBound: true });
    get.mockResolvedValue({ timezone: "UTC", encryptedPreferences: "sealed" } as never);

    await expect(service.getUserSettings()).resolves.toMatchObject({ eventContentBound: true });
    expect(provider.bound).toBe(true);
  });

  it("does not mark the account that took over while the previous one's settings were opened", async () => {
    const { get, provider, service } = setup();
    jest.spyOn(provider, "decryptJson").mockImplementation(async () => {
      provider.current = false;
      return { eventContentBound: true };
    });
    get.mockResolvedValue({ timezone: "UTC", encryptedPreferences: "sealed" } as never);

    await service.getUserSettings();
    expect(provider.bound).toBe(false);
  });
});
