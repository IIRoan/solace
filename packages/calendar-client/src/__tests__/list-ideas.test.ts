import { describe, expect, it, jest } from "@jest/globals";
import { NoopE2eeProvider } from "@workspace/e2ee";
import {
  listShareInviteAad,
  listShareKeyAad,
  listShareSettingsAad,
  mergeListSections,
  resolveListSections,
  type ListItemContent,
  type ListSection,
  type UserSettings,
} from "@workspace/calendar-core";

import { CalendarApiService } from "../calendar-api-service";
import { HttpClient } from "../http-client";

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

function setup(e2ee = new SealingProvider()) {
  const client = new HttpClient({ baseURL: "https://api.test", retries: 0 });
  const post = jest
    .spyOn(client, "post")
    .mockImplementation(async (_path: string, body: unknown) => ({ ...(body as object), createdAt: at, updatedAt: at }) as never);
  const put = jest
    .spyOn(client, "put")
    .mockImplementation(async (path: string, body: unknown) => ({ id: path.split("/").pop(), ...(body as object), createdAt: at, updatedAt: at }) as never);
  return { client, post, put, service: new CalendarApiService(client, e2ee) };
}

describe("list ideas", () => {
  it("sends ideas only sealed and bound to their id", async () => {
    const { post, put, service } = setup();

    const created = await service.createListIdea(ID, content, null);
    await service.updateListIdea(ID, { ...content, stage: "next" }, null);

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
    const { client, service } = setup();
    jest.spyOn(client, "get").mockResolvedValue({
      items: [
        item(ID, null, `sealed(list-item:v1:${ID}):${JSON.stringify(content)}`),
        item(OTHER_ID, null, `sealed(list-item:v1:${ID}):${JSON.stringify(content)}`),
        item(ID, null, `sealed(list-item:v1:${ID}):${JSON.stringify({ title: "no kind" })}`),
      ],
      share: null,
    } as never);

    const board = await service.listListIdeas();

    expect(board.ideas.map((idea) => idea.content)).toEqual([content, null, null]);
    expect(board.share).toBeNull();
  });
});

describe("shared lists", () => {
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
    const { client, put, service } = setup();
    jest.spyOn(client, "get").mockResolvedValue({
      items: [
        item(ID, SHARE_ID, `shared(${hex(LIST_KEY)})(list-item:v1:${ID}):${JSON.stringify(content)}`),
        item(OTHER_ID, null, `sealed(list-item:v1:${OTHER_ID}):${JSON.stringify(content)}`),
      ],
      share: { id: SHARE_ID, encryptedKey: sealedKey, encryptionKeyVersion: 1, ended: false, members: [member(true), member(false)] },
    } as never);

    const board = await service.listListIdeas();

    expect(board.share?.key).toEqual(LIST_KEY);
    expect(board.ideas.map((idea) => [idea.shareId, idea.content])).toEqual([
      [SHARE_ID, content],
      [SHARE_ID, content],
    ]);
    expect(put).toHaveBeenCalledWith(`/api/lists/items/${OTHER_ID}`, {
      encryptedContent: `shared(${hex(LIST_KEY)})(list-item:v1:${OTHER_ID}):${JSON.stringify(content)}`,
      encryptionKeyVersion: 1,
      shareId: SHARE_ID,
    });
  });

  it("keeps a copy of every idea of an ended shared list before leaving it", async () => {
    const { client, post, service } = setup();
    jest.spyOn(client, "get").mockResolvedValue({
      items: [item(ID, SHARE_ID, `shared(${hex(LIST_KEY)})(list-item:v1:${ID}):${JSON.stringify(content)}`)],
      share: { id: SHARE_ID, encryptedKey: sealedKey, encryptionKeyVersion: 1, ended: true, members: [member(true)] },
    } as never);
    const leave = jest.spyOn(client, "delete").mockResolvedValue({ success: true, message: "Left" } as never);

    const board = await service.listListIdeas();

    const copyId = Buffer.from(`account:listcopy${ID}`).subarray(0, 16).toString("hex");
    expect(post).toHaveBeenCalledWith("/api/lists/items", {
      id: copyId,
      encryptedContent: `sealed(list-item:v1:${copyId}):${JSON.stringify(content)}`,
      encryptionKeyVersion: 1,
      shareId: null,
    });
    expect(post.mock.invocationCallOrder[0]).toBeLessThan(leave.mock.invocationCallOrder[0] ?? 0);
    expect(leave).toHaveBeenCalledWith("/api/lists/share");
    expect(board).toEqual({
      ideas: [expect.objectContaining({ id: copyId, shareId: null, content })],
      share: null,
      leftShare: true,
    });
  });

  it("stays in an ended shared list while a copy cannot be saved", async () => {
    const { client, post, service } = setup();
    jest.spyOn(client, "get").mockResolvedValue({
      items: [item(ID, SHARE_ID, `shared(${hex(LIST_KEY)})(list-item:v1:${ID}):${JSON.stringify(content)}`)],
      share: { id: SHARE_ID, encryptedKey: sealedKey, encryptionKeyVersion: 1, ended: true, members: [member(true)] },
    } as never);
    post.mockRejectedValueOnce(new TypeError("offline"));
    const leave = jest.spyOn(client, "delete");

    const board = await service.listListIdeas();
    expect(leave).not.toHaveBeenCalled();
    expect(board.share?.ended).toBe(true);
    expect(board.ideas.map((idea) => idea.shareId)).toEqual([SHARE_ID]);
  });

  it("carries the list key in an invite only the link's secret opens", async () => {
    const { client, post, service } = setup();
    const keep = jest.spyOn(service, "updateUserSettings").mockResolvedValue({} as UserSettings);
    const link = await service.createListShareInvite({ id: SHARE_ID, key: LIST_KEY }, "https://solace.test");
    const sent = post.mock.calls[0]?.[1] as { id: string; sealedKey: string };
    expect(link.startsWith(`https://solace.test/lists#join=${sent.id}.`)).toBe(true);
    expect(sent.sealedKey).toContain(listShareInviteAad(SHARE_ID, sent.id));
    expect(keep).toHaveBeenCalledWith({ listInvite: link });
    jest.spyOn(client, "get").mockResolvedValue({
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
    const { client, service } = setup();
    const link = `https://solace.test/lists#join=${OTHER_ID}.${Buffer.from(new Uint8Array(32).fill(3)).toString("base64url")}`;
    const settings = jest.spyOn(service, "getUserSettings").mockResolvedValue({ listInvite: link } as UserSettings);
    const get = jest.spyOn(client, "get");
    const load = (openInviteId: string | null) => {
      get.mockResolvedValueOnce({
        items: [],
        share: { id: SHARE_ID, encryptedKey: sealedKey, encryptionKeyVersion: 1, ended: false, members: [member(true)], openInviteId },
      } as never);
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
    const { client, put, service } = setup();
    ownSections(service, [hikes]);
    jest.spyOn(client, "get").mockResolvedValue({
      items: [item(OTHER_ID, null, `sealed(list-item:v1:${OTHER_ID}):${JSON.stringify(content)}`)],
      share: share(false, [books]),
    } as never);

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
    const { client, put, service } = setup();
    put.mockRejectedValueOnce({ error: "Conflict", message: "changed", statusCode: 409 });
    jest.spyOn(client, "get").mockResolvedValue({ items: [], share: share(false, [books]) } as never);
    const opened = { id: SHARE_ID, ended: false, members: [], key: LIST_KEY, sections: null, encryptedSettings: null, inviteLink: null };

    const saved = await service.saveListSections(opened, (current) => [...current, hikes]);

    expect(put).toHaveBeenCalledTimes(2);
    expect(put.mock.calls[1]?.[1]).toEqual({
      encryptedSettings: sealSections([...resolveListSections([books]), hikes]),
      expectedEncryptedSettings: sealSections([books]),
    });
    expect(saved.sections?.map((section) => section.id)).toContain(books.id);
  });

  it("moves an ended shared list's sections into the account's settings before leaving it", async () => {
    const { client, service } = setup();
    ownSections(service, [books]);
    const write = jest.spyOn(service, "updateUserSettings").mockResolvedValue({} as UserSettings);
    jest.spyOn(client, "get").mockResolvedValue({ items: [], share: share(true, [hikes]) } as never);
    const leave = jest.spyOn(client, "delete").mockResolvedValue({ success: true, message: "Left" } as never);

    const board = await service.listListIdeas();

    expect(write).toHaveBeenCalledWith({ listSections: mergeListSections([hikes], resolveListSections([books])) });
    expect(write.mock.invocationCallOrder[0]).toBeLessThan(leave.mock.invocationCallOrder[0] ?? 0);
    expect(board.leftShare).toBe(true);
  });
});
