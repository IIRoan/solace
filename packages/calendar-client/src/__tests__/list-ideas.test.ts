import { createHash } from "node:crypto";
import { describe, expect, it, jest } from "@jest/globals";
import { NoopE2eeProvider } from "@workspace/e2ee";
import {
  listShareInviteAad,
  listShareKeyAad,
  listShareSettingsAad,
  mergeListSections,
  resolveListSections,
  type Calendar,
  type ListItemContent,
  type ListSection,
  type UserSettings,
} from "@workspace/calendar-core";

import { CalendarApiService } from "../calendar-api-service";
import { HttpClient } from "../http-client";
import { syncListDateEvents } from "../use-lists";
import { spyOnRequests } from "./spy-on-requests";

class SealingProvider extends NoopE2eeProvider {
  async hasActiveSession() {
    return true;
  }
  async encryptJson(value: unknown, aad: string) {
    return `sealed(${aad}):${JSON.stringify(value)}`;
  }
  async decryptJson(encrypted: string, aad: string) {
    const prefix = `sealed(${aad}):`;
    return encrypted.startsWith(prefix) ? (JSON.parse(encrypted.slice(prefix.length)) as unknown) : null;
  }
  async createSharedKey() {
    return new Uint8Array(32).fill(9);
  }
  async encryptJsonWithKey(key: Uint8Array, value: unknown, aad: string) {
    return `shared(${hex(key)})(${aad}):${JSON.stringify(value)}`;
  }
  async decryptJsonWithKey(key: Uint8Array, encrypted: string, aad: string) {
    const prefix = `shared(${hex(key)})(${aad}):`;
    return encrypted.startsWith(prefix) ? (JSON.parse(encrypted.slice(prefix.length)) as unknown) : null;
  }
  async createBlindIndexTokens(value: string) {
    return [Buffer.from(`account:${value}`).toString("base64url")];
  }
}

function hex(bytes: Uint8Array) {
  return Buffer.from(bytes).toString("hex");
}

const ID = "0123456789abcdef0123456789abcdef";
const OTHER_ID = "fedcba9876543210fedcba9876543210";
const content: ListItemContent = {
  v: 1,
  kind: "cook",
  stage: "idea",
  title: "Weeknight curry",
  links: [],
  ingredients: [{ name: "2 onions", have: false }],
  steps: [],
};
const at = new Date("2026-12-06T12:00:00.000Z");
const SHARE_ID = "5".repeat(32);
const LIST_KEY = new Uint8Array(32).fill(7);
const sealedKey = `sealed(${listShareKeyAad(SHARE_ID)}):${JSON.stringify({ key: Buffer.from(LIST_KEY).toString("base64url") })}`;
const member = (you: boolean) => ({ name: you ? "Ada Example" : "Bo Example", email: you ? "ada@solace.test" : "bo@solace.test", you });

function item(id: string, shareId: string | null, sealed: string) {
  return { id, shareId, encryptedContent: sealed, encryptionKeyVersion: 1, createdAt: at, updatedAt: at };
}

type Item = ReturnType<typeof item>;

function setup(e2ee = new SealingProvider()) {
  const client = new HttpClient({ baseURL: "https://api.test", retries: 0 });
  let synced: { ids: string[]; items: Item[]; share: unknown } = { ids: [], items: [], share: null };
  const post = spyOnRequests(client, "post")
    .mockImplementation(async (path: string, body: unknown) =>
      (path === "/api/lists/sync" ? synced : { ...(body as object), createdAt: at, updatedAt: at }) as never,
    );
  const put = spyOnRequests(client, "put")
    .mockImplementation(async (path: string, body: unknown) => ({ id: path.split("/").pop(), ...(body as object), createdAt: at, updatedAt: at }) as never);
  /** What the next sync answers: every idea's id, and `items` sealed. */
  const serve = (items: Item[], share: unknown = null, ids = items.map((entry) => entry.id)) => {
    synced = { ids, items, share };
  };
  return { client, post, put, serve, service: new CalendarApiService(client, e2ee) };
}

describe("list ideas", () => {
  it("sends ideas only sealed and bound to their id", async () => {
    const { post, put, service } = setup();

    const created = await service.createListIdea(ID, content, null);
    await service.updateListIdea(ID, { ...content, stage: "next" }, null, at);

    expect(post).toHaveBeenCalledWith("/api/lists/items", {
      id: ID,
      encryptedContent: `sealed(list-item:v1:${ID}):${JSON.stringify(content)}`,
      encryptionKeyVersion: 1,
      shareId: null,
    });
    expect(JSON.stringify(put.mock.calls[0]?.[1])).toContain(`sealed(list-item:v1:${ID})`);
    expect(created).toEqual({ id: ID, shareId: null, createdAt: at, updatedAt: at, content });
  });

  it("refuses to send an idea without an unlocked session", async () => {
    const { post, service } = setup(new NoopE2eeProvider() as SealingProvider);
    await expect(service.createListIdea(ID, content, null)).rejects.toBeDefined();
    expect(post).not.toHaveBeenCalled();
  });

  it("opens ideas and leaves moved or unreadable ones without content", async () => {
    const { serve, service } = setup();
    const THIRD_ID = "a".repeat(32);
    serve([
      item(ID, null, `sealed(list-item:v1:${ID}):${JSON.stringify(content)}`),
      item(OTHER_ID, null, `sealed(list-item:v1:${ID}):${JSON.stringify(content)}`),
      item(THIRD_ID, null, `sealed(list-item:v1:${THIRD_ID}):${JSON.stringify({ title: "no kind" })}`),
    ]);

    const board = await service.listListIdeas();

    expect(board.ideas.map((idea) => idea.content)).toEqual([content, null, null]);
    expect(board.share).toBeNull();
  });

  it("downloads only ideas the cached board lacks at their version and drops ideas gone from the server", async () => {
    const { post, serve, service } = setup();
    const THIRD_ID = "a".repeat(32);
    const later = new Date("2026-12-07T12:00:00.000Z");
    const cached = {
      share: null,
      ideas: [
        { id: ID, shareId: null, createdAt: at, updatedAt: at, content },
        { id: OTHER_ID, shareId: null, createdAt: at, updatedAt: at, content },
        { id: THIRD_ID, shareId: null, createdAt: at, updatedAt: at, content },
        { id: "b".repeat(32), shareId: null, createdAt: at, updatedAt: at, content: null },
      ],
    };
    const edited = { ...content, stage: "next" as const };
    serve(
      [{ ...item(OTHER_ID, null, `sealed(list-item:v1:${OTHER_ID}):${JSON.stringify(edited)}`), updatedAt: later }],
      null,
      [OTHER_ID, ID],
    );

    const board = await service.listListIdeas(cached);

    expect(post).toHaveBeenCalledWith("/api/lists/sync", {
      known: [ID, OTHER_ID, THIRD_ID].map((id) => ({ id, updatedAt: at.toISOString() })),
    });
    expect(board.ideas).toEqual([
      { id: OTHER_ID, shareId: null, createdAt: at, updatedAt: later, content: edited },
      cached.ideas[0],
    ]);
  });

  it("opens the sealed ideas a device kept on a cold start and keeps only what changed", async () => {
    const { post, serve, service } = setup();
    const THIRD_ID = "a".repeat(32);
    const later = new Date("2026-12-07T12:00:00.000Z");
    const wire = (id: string, updatedAt = at, value: unknown = content) => ({
      ...item(id, null, `sealed(list-item:v1:${id}):${JSON.stringify(value)}`),
      createdAt: at.toISOString(),
      updatedAt: updatedAt.toISOString(),
    });
    const keep = jest.fn(async () => undefined);
    const store = { read: async () => [wire(ID), wire(OTHER_ID), wire(THIRD_ID), { id: "not hex" }], keep };
    const edited = { ...content, stage: "next" as const };
    serve(
      [{ ...item(OTHER_ID, null, `sealed(list-item:v1:${OTHER_ID}):${JSON.stringify(edited)}`), updatedAt: later }],
      null,
      [OTHER_ID, ID],
    );

    const board = await service.listListIdeas(undefined, store);

    expect(post).toHaveBeenCalledWith("/api/lists/sync", {
      known: [ID, OTHER_ID, THIRD_ID].map((id) => ({ id, updatedAt: at.toISOString() })),
    });
    expect(board.ideas).toEqual([
      { id: OTHER_ID, shareId: null, createdAt: at, updatedAt: later, content: edited },
      { id: ID, shareId: null, createdAt: at, updatedAt: at, content },
    ]);
    expect(keep).toHaveBeenCalledWith([OTHER_ID, ID], [wire(OTHER_ID, later, edited)]);
  });

  it("asks again for the rest of a board too large for one answer", async () => {
    const { post, service } = setup();
    const sealed = (id: string) => item(id, null, `sealed(list-item:v1:${id}):${JSON.stringify(content)}`);
    const keep = jest.fn(async () => undefined);
    post
      .mockImplementationOnce(async () => ({ ids: null, items: [sealed(ID)], share: null }) as never)
      .mockImplementationOnce(async () => ({ ids: [ID, OTHER_ID], items: [sealed(OTHER_ID)], share: null }) as never);

    const board = await service.listListIdeas(undefined, { read: async () => [], keep });

    expect(post).toHaveBeenLastCalledWith("/api/lists/sync", { known: [{ id: ID, updatedAt: at.toISOString() }] });
    expect(board.ideas.map(({ id }) => id)).toEqual([ID, OTHER_ID]);
    expect(keep).toHaveBeenCalledWith([ID, OTHER_ID], [ID, OTHER_ID].map((id) => expect.objectContaining({ id })));
  });

  it("downloads its own ideas again while the kept copy still needs an earlier account key", async () => {
    const { post, serve, service } = setup();
    const kept = (id: string, shareId: string | null, version: number) => ({
      ...item(id, shareId, JSON.stringify({ version, algorithm: "AES-GCM", iv: "aXY", ciphertext: "Y3Q" })),
      createdAt: at.toISOString(),
      updatedAt: at.toISOString(),
    });
    serve([], null, []);

    await service.listListIdeas(undefined, {
      read: async () => [kept(ID, null, 1), kept(OTHER_ID, null, 2), kept("a".repeat(32), SHARE_ID, 1)],
      keep: async () => undefined,
    });

    expect(post).toHaveBeenCalledWith("/api/lists/sync", {
      known: [OTHER_ID, "a".repeat(32)].map((id) => ({ id, updatedAt: at.toISOString() })),
    });
  });
});

describe("shared lists", () => {
  it("keeps a frozen board with an unreadable idea until every original and replacement opens", async () => {
    const { client, post, serve, service } = setup();
    const shared = { id: SHARE_ID, encryptedKey: sealedKey, encryptionKeyVersion: 1, ended: true, members: [member(true)] };
    const readable = item(ID, SHARE_ID, `shared(${hex(LIST_KEY)})(list-item:v1:${ID}):${JSON.stringify(content)}`);
    const recovered = item(OTHER_ID, SHARE_ID, `shared(${hex(LIST_KEY)})(list-item:v1:${OTHER_ID}):${JSON.stringify(content)}`);
    const leave = spyOnRequests(client, "delete").mockResolvedValue({ success: true } as never);
    serve([readable, { ...recovered, encryptedContent: "unreadable" }], shared);
    const blocked = await service.listListIdeas();
    expect(blocked.share?.ended).toBe(true);
    expect(leave).not.toHaveBeenCalled();
    expect(post.mock.calls.filter(([path]) => path === "/api/lists/items")).toHaveLength(0);
    serve([readable, recovered], shared);
    expect((await service.listListIdeas()).leftShare).toBe(true);
    expect(post.mock.calls.filter(([path]) => path === "/api/lists/items")).toHaveLength(2);
    expect(leave).toHaveBeenCalledTimes(1);
  });
  it("seals a shared idea with the list key, never the account key", async () => {
    const { post, service } = setup();

    const created = await service.createListIdea(ID, content, { id: SHARE_ID, key: LIST_KEY });

    expect(post).toHaveBeenCalledWith("/api/lists/items", {
      id: ID,
      encryptedContent: `shared(${hex(LIST_KEY)})(list-item:v1:${ID}):${JSON.stringify(content)}`,
      encryptionKeyVersion: 1,
      shareId: SHARE_ID,
    });
    expect(created.shareId).toBe(SHARE_ID);
  });

  it("opens the list key with the account's own sealed copy and moves the account's ideas into the shared list", async () => {
    const { put, serve, service } = setup();
    serve(
      [
        item(ID, SHARE_ID, `shared(${hex(LIST_KEY)})(list-item:v1:${ID}):${JSON.stringify(content)}`),
        item(OTHER_ID, null, `sealed(list-item:v1:${OTHER_ID}):${JSON.stringify(content)}`),
      ],
      { id: SHARE_ID, encryptedKey: sealedKey, encryptionKeyVersion: 1, ended: false, members: [member(true), member(false)] },
    );

    const board = await service.listListIdeas();

    expect(board.share?.key).toEqual(LIST_KEY);
    expect(board.ideas.map((idea) => [idea.shareId, idea.content])).toEqual([
      [SHARE_ID, content],
      [SHARE_ID, content],
    ]);
    expect(put).toHaveBeenCalledWith(`/api/lists/items/${OTHER_ID}`, {
      expectedUpdatedAt: at.toISOString(),
      encryptedContent: `shared(${hex(LIST_KEY)})(list-item:v1:${OTHER_ID}):${JSON.stringify(content)}`,
      encryptionKeyVersion: 1,
      shareId: SHARE_ID,
    });
  });

  it("keeps a copy of every idea of an ended shared list before leaving it", async () => {
    const { client, post, serve, service } = setup();
    serve(
      [item(ID, SHARE_ID, `shared(${hex(LIST_KEY)})(list-item:v1:${ID}):${JSON.stringify(content)}`)],
      { id: SHARE_ID, encryptedKey: sealedKey, encryptionKeyVersion: 1, ended: true, members: [member(true)] },
    );
    const leave = spyOnRequests(client, "delete").mockResolvedValue({ success: true, message: "Left" } as never);

    const board = await service.listListIdeas();

    const copyId = Buffer.from(`account:listcopy${ID}`).subarray(0, 16).toString("hex");
    expect(post).toHaveBeenCalledWith("/api/lists/items", {
      id: copyId,
      encryptedContent: `sealed(list-item:v1:${copyId}):${JSON.stringify(content)}`,
      encryptionKeyVersion: 1,
      shareId: null,
    });
    expect(post.mock.invocationCallOrder.at(-1)).toBeLessThan(leave.mock.invocationCallOrder[0] ?? 0);
    expect(leave).toHaveBeenCalledWith("/api/lists/share");
    expect(board).toEqual({
      ideas: [expect.objectContaining({ id: copyId, shareId: null, content })],
      share: null,
      leftShare: true,
    });
  });

  it("stays in an ended shared list while a copy cannot be saved", async () => {
    const { client, post, serve, service } = setup();
    serve(
      [item(ID, SHARE_ID, `shared(${hex(LIST_KEY)})(list-item:v1:${ID}):${JSON.stringify(content)}`)],
      { id: SHARE_ID, encryptedKey: sealedKey, encryptionKeyVersion: 1, ended: true, members: [member(true)] },
    );
    const sync = post.getMockImplementation();
    post.mockImplementation(async (path: string, body: unknown) => {
      if (path === "/api/lists/items") throw new TypeError("offline");
      return sync?.(path, body) as never;
    });
    const leave = spyOnRequests(client, "delete");

    const board = await service.listListIdeas();
    expect(leave).not.toHaveBeenCalled();
    expect(board.share?.ended).toBe(true);
    expect(board.ideas.map((idea) => idea.shareId)).toEqual([SHARE_ID]);
  });

  it("keeps the original when an earlier replacement is unreadable", async () => {
    const { client, serve, service } = setup();
    const copyId = Buffer.from(`account:listcopy${ID}`).subarray(0, 16).toString("hex");
    serve([
      item(ID, SHARE_ID, `shared(${hex(LIST_KEY)})(list-item:v1:${ID}):${JSON.stringify(content)}`),
      item(copyId, null, "unreadable"),
    ], { id: SHARE_ID, encryptedKey: sealedKey, encryptionKeyVersion: 1, ended: true, members: [member(true)] });
    const leave = spyOnRequests(client, "delete");
    expect((await service.listListIdeas()).share?.ended).toBe(true);
    expect(leave).not.toHaveBeenCalled();
  });

  it("carries the list key in an invite only the link's secret opens", async () => {
    const { client, post, service } = setup();
    const keep = jest.spyOn(service, "updateUserSettings").mockResolvedValue({} as UserSettings);
    const link = await service.createListShareInvite({ id: SHARE_ID, key: LIST_KEY }, "https://solace.test");
    const sent = post.mock.calls[0]?.[1] as { id: string; sealedKey: string };
    expect(link.startsWith(`https://solace.test/lists#join=${sent.id}.`)).toBe(true);
    expect(sent.sealedKey).toContain(listShareInviteAad(SHARE_ID, sent.id));
    expect(keep).toHaveBeenCalledWith({ listInvite: link });
    spyOnRequests(client, "get").mockResolvedValue({
      id: sent.id,
      shareId: SHARE_ID,
      sealedKey: sent.sealedKey,
      inviterName: "Ada Example",
      inviterEmail: "ada@solace.test",
      expiresAt: at,
    } as never);

    const invite = await service.openListShareInvite(link);
    expect(invite.key).toEqual(LIST_KEY);

    const forged = `${link.slice(0, -4)}AAAA`;
    await expect(service.openListShareInvite(forged)).rejects.toMatchObject({ message: "This invite link is not complete." });
  });

  it("shows the saved link again only while the server still lists that invite as open", async () => {
    const { serve, service } = setup();
    const link = `https://solace.test/lists#join=${OTHER_ID}.${Buffer.from(new Uint8Array(32).fill(3)).toString("base64url")}`;
    const settings = jest.spyOn(service, "getUserSettings").mockResolvedValue({ listInvite: link } as UserSettings);
    const load = (openInviteId: string | null) => {
      serve([], { id: SHARE_ID, encryptedKey: sealedKey, encryptionKeyVersion: 1, ended: false, members: [member(true)], openInviteId });
      return service.listListIdeas();
    };

    expect((await load(OTHER_ID)).share?.inviteLink).toBe(link);
    expect((await load(ID)).share?.inviteLink).toBeNull();
    settings.mockClear();
    expect((await load(null)).share?.inviteLink).toBeNull();
    expect(settings).not.toHaveBeenCalled();
  });

  it("joins with the list key sealed under the joining account's own key", async () => {
    const { post, service } = setup();
    await service.joinListShare({
      id: OTHER_ID,
      shareId: SHARE_ID,
      key: LIST_KEY,
      inviterName: "Ada Example",
      inviterEmail: "ada@solace.test",
      expiresAt: at,
    });
    expect(post).toHaveBeenCalledWith(`/api/lists/invites/${OTHER_ID}/accept`, {
      encryptedKey: sealedKey,
      encryptionKeyVersion: 1,
    });
  });
});

describe("shared list sections", () => {
  const hikes: ListSection = { id: "a".repeat(32), label: "Hikes", color: "teal" };
  const books: ListSection = { id: "b".repeat(32), label: "Books", color: "indigo" };
  const sealSections = (sections: ListSection[]) =>
    `shared(${hex(LIST_KEY)})(${listShareSettingsAad(SHARE_ID)}):${JSON.stringify({ v: 1, sections })}`;
  const share = (ended: boolean, sections: ListSection[] | null) => ({
    id: SHARE_ID,
    encryptedKey: sealedKey,
    encryptionKeyVersion: 1,
    ended,
    members: [member(true), member(false)],
    encryptedSettings: sections ? sealSections(sections) : null,
  });
  const ownSections = (service: CalendarApiService, sections: ListSection[] | undefined) =>
    jest.spyOn(service, "getUserSettings").mockResolvedValue({ listSections: sections } as UserSettings);

  it("seals a new shared list's sections with its key", async () => {
    const { post, service } = setup();
    ownSections(service, [hikes]);

    const created = await service.createListShare();

    const sent = post.mock.calls[0]?.[1] as { encryptedSettings?: string };
    expect(sent.encryptedSettings).toBe(
      `shared(${hex(created.key)})(${listShareSettingsAad(created.id)}):${JSON.stringify({ v: 1, sections: [hikes] })}`,
    );
  });

  it("carries the account's own sections into the shared list before its ideas", async () => {
    const { put, serve, service } = setup();
    ownSections(service, [hikes]);
    serve([item(OTHER_ID, null, `sealed(list-item:v1:${OTHER_ID}):${JSON.stringify(content)}`)], share(false, [books]));

    const board = await service.listListIdeas();

    const merged = mergeListSections(resolveListSections([books]), [hikes]);
    expect(put.mock.calls[0]).toEqual([
      "/api/lists/share/settings",
      { encryptedSettings: sealSections(merged), expectedEncryptedSettings: sealSections([books]) },
    ]);
    expect(put.mock.calls[1]?.[0]).toBe(`/api/lists/items/${OTHER_ID}`);
    expect(board.share?.sections).toEqual(merged);
  });

  it("makes a section change again over the other member's newer sections", async () => {
    const { post, put, serve, service } = setup();
    put.mockRejectedValueOnce({ error: "Conflict", message: "changed", statusCode: 409 });
    serve([], share(false, [books]));
    const opened = { id: SHARE_ID, ended: false, members: [], key: LIST_KEY, sections: null, encryptedSettings: null, inviteLink: null };

    const saved = await service.saveListSections(opened, (current) => [...current, hikes], [{ id: ID, updatedAt: at }]);
    expect(post).toHaveBeenCalledWith("/api/lists/sync", { known: [{ id: ID, updatedAt: at.toISOString() }] });

    expect(put).toHaveBeenCalledTimes(2);
    expect(put.mock.calls[1]?.[1]).toEqual({
      encryptedSettings: sealSections([...resolveListSections([books]), hikes]),
      expectedEncryptedSettings: sealSections([books]),
    });
    expect(saved.sections?.map((section) => section.id)).toContain(books.id);
  });

  it("never replaces sections a newer app wrote with the defaults shown for them", async () => {
    const { put, service } = setup();
    const opened = { id: SHARE_ID, ended: false, members: [], key: LIST_KEY, sections: null, encryptedSettings: "from-later", inviteLink: null };

    await expect(service.saveListSections(opened, (current) => current)).rejects.toMatchObject({
      message: "These sections were saved by a newer Solace. Update to change them.",
    });
    expect(put).not.toHaveBeenCalled();
  });

  it("moves an ended shared list's sections into the account's settings before leaving it", async () => {
    const { client, serve, service } = setup();
    ownSections(service, [books]);
    const write = jest.spyOn(service, "updateUserSettings").mockResolvedValue({} as UserSettings);
    serve([], share(true, [hikes]));
    const leave = spyOnRequests(client, "delete").mockResolvedValue({ success: true, message: "Left" } as never);

    const board = await service.listListIdeas();

    expect(write).toHaveBeenCalledWith({ listSections: mergeListSections([hikes], resolveListSections([books])) });
    expect(write.mock.invocationCallOrder[0]).toBeLessThan(leave.mock.invocationCallOrder[0] ?? 0);
    expect(board.leftShare).toBe(true);
  });
});

describe("a planned date's own event in each account's calendar", () => {
  const PLAN = "d".repeat(32);
  const GONE = "f".repeat(32);
  const day = { start: "2026-12-19T18:00:00.000Z", end: "2026-12-19T20:00:00.000Z" };
  const later = { start: "2026-12-20T18:00:00.000Z", end: "2026-12-20T20:00:00.000Z" };
  const settings = { timezone: "Europe/Amsterdam", defaultCalendarId: "cal" };
  const notFound = { statusCode: 404, message: "Not found" };
  const calendars = async () => [{ id: "cal", kind: "owned", isSyncOnly: false, isDefault: true, isVisible: true, name: "Home" } as Calendar];
  const dateIdea = (range: typeof day) => ({
    id: ID,
    shareId: "s".repeat(32),
    createdAt: at,
    updatedAt: at,
    content: { ...content, kind: "date", planned: { ...range, id: PLAN } } as ListItemContent,
  });

  function eventsApi(create: () => Promise<never> = async () => ({ id: "x" }) as never) {
    return {
      listDateEventId: jest.fn(async (plan: string) => `event-${plan.slice(0, 4)}`),
      createEvent: jest.fn(async (..._args: unknown[]) => create()),
      updateEvent: jest.fn(async (..._args: unknown[]) => ({}) as never),
      deleteEvent: jest.fn(async (..._args: unknown[]): Promise<never> => {
        throw notFound;
      }),
    };
  }

  it("makes the account's own event under its keyed id for a date the other member planned", async () => {
    const api = eventsApi();
    await expect(syncListDateEvents(api, [dateIdea(day)], {}, settings, calendars)).resolves.toEqual({ held: { [PLAN]: day }, failed: [] });
    expect(api.createEvent).toHaveBeenCalledWith(expect.objectContaining({ title: content.title, calendarId: "cal", ...day }), "event-dddd");
  });

  it("takes over the event another device or the event editor already made", async () => {
    const api = eventsApi(async () => {
      throw { statusCode: 409, message: "Resource already exists" };
    });
    await expect(syncListDateEvents(api, [dateIdea(day)], {}, settings, calendars)).resolves.toEqual({ held: { [PLAN]: day }, failed: [] });
    expect(api.updateEvent).toHaveBeenCalledWith("event-dddd", { ...day, timezone: "Europe/Amsterdam" });
  });

  it("moves its event with the date, and removes the one of a date that is gone", async () => {
    const api = eventsApi();
    const result = await syncListDateEvents(api, [dateIdea(later)], { [PLAN]: day, [GONE]: day }, settings, calendars);
    expect(result).toEqual({ held: { [PLAN]: later }, failed: [] });
    expect(api.updateEvent).toHaveBeenCalledWith("event-dddd", { ...later, timezone: "Europe/Amsterdam" });
    expect(api.deleteEvent).toHaveBeenCalledWith("event-ffff");
    expect(api.createEvent).not.toHaveBeenCalled();
  });

  it("keeps a step that failed as it was, to try again", async () => {
    const api = eventsApi(async () => {
      throw { statusCode: 500, message: "Server error" };
    });
    await expect(syncListDateEvents(api, [dateIdea(day)], {}, settings, calendars)).resolves.toEqual({ held: {}, failed: [PLAN] });
  });

  it("keys each date's event by the account", async () => {
    // Stands in for the account's HMAC, which gives every planning its own token.
    class KeyedProvider extends SealingProvider {
      async createBlindIndexTokens(value: string) {
        return [createHash("sha256").update(`account:${value}`).digest("base64url")];
      }
    }
    const { service } = setup(new KeyedProvider());
    const id = await service.listDateEventId(PLAN);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    await expect(service.listDateEventId(PLAN)).resolves.toBe(id);
    await expect(service.listDateEventId(GONE)).resolves.not.toBe(id);
  });
});
