/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import {
  LIST_IDEAS_QUERY_KEY,
  LIST_IMAGE_PREFIX,
  LIST_PICTURES_VERSION,
  changeListSection,
  listContentFromTitle,
  listPlanDraft,
  resolveListSections,
  type ListBoard,
  type ListIdea,
  type ListSection,
  type ListShareView,
} from "@workspace/calendar-core";
import {
  useListIdeas,
  useListPicturesRefresh,
  useListPlan,
  useListSections,
  useListSharing,
  type ListsApi,
  type ListsPlatform,
} from "@workspace/calendar-client/use-lists";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SHARE_ID = "5".repeat(32);
const KEY = new Uint8Array(32).fill(7);
const content = listContentFromTitle("Picnic in the park", "date");
const at = new Date("2026-12-07T12:00:00.000Z");
const idea = (id: string, shareId: string | null): ListIdea => ({ id, shareId, content, createdAt: at, updatedAt: at });
const hikes: ListSection = { id: "6".repeat(32), label: "Hikes", color: "teal" };
const openShare = (ended = false, sections: ListSection[] | null = null): ListShareView => ({
  id: SHARE_ID,
  ended,
  members: [],
  key: KEY,
  sections,
  encryptedSettings: sections ? "sealed-sections" : null,
  inviteLink: null,
});

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

function mount(board: ListBoard, ownSections?: ListSection[]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  queryClient.setQueryData(LIST_IDEAS_QUERY_KEY, board);
  const saved = (id: string) => Promise.resolve(idea(id, null));
  const api = {
    endListShare: jest.fn<ListsApi["endListShare"]>(() => Promise.resolve()),
    joinListShare: jest.fn<ListsApi["joinListShare"]>(() => Promise.resolve()),
    listListIdeas: jest.fn<ListsApi["listListIdeas"]>(() => Promise.resolve(board)),
    createListIdea: jest.fn<ListsApi["createListIdea"]>(saved),
    updateListIdea: jest.fn<ListsApi["updateListIdea"]>(saved),
    deleteListIdea: jest.fn<ListsApi["deleteListIdea"]>(() => Promise.resolve()),
    saveListSections: jest.fn<ListsApi["saveListSections"]>((share, change) =>
      Promise.resolve({ ...share, sections: change(resolveListSections(share.sections)), encryptedSettings: "resealed" }),
    ),
  };
  const notify = jest.fn();
  const refreshSettings = jest.fn();
  const saveOwn = jest.fn<(sections: ListSection[]) => void>();
  // The board, its writes, sections and joining call only these methods.
  const platform: ListsPlatform = { api: api as unknown as ListsApi, notify, refreshSettings };
  const result: {
    current?: ReturnType<typeof useListIdeas>;
    sharing?: ReturnType<typeof useListSharing>;
    sections?: ReturnType<typeof useListSections>;
  } = {};
  function Probe() {
    result.current = useListIdeas(platform, true);
    result.sharing = useListSharing(platform, () => "https://solace.test");
    result.sections = useListSections(platform, true, { saved: ownSections, save: saveOwn });
    return null;
  }
  const container = document.createElement("div");
  root = createRoot(container);
  act(() => root?.render(<QueryClientProvider client={queryClient}><Probe /></QueryClientProvider>));
  return { api, notify, refreshSettings, saveOwn, queryClient, result };
}

async function settle() {
  await act(async () => {
    // A write's answer reaches the screen a timer or two after it.
    for (let tick = 0; tick < 3; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("shared list writes", () => {
  it("seals new and shared ideas for the open shared list and the account's own with the account key", async () => {
    const share = openShare();
    const { api, result } = mount({ ideas: [idea("a".repeat(32), SHARE_ID), idea("b".repeat(32), null)], share });

    act(() => result.current?.create.mutate({ id: "c".repeat(32), content }));
    await settle();
    act(() => result.current?.update.mutate({ id: "a".repeat(32), content }));
    await settle();
    act(() => result.current?.update.mutate({ id: "b".repeat(32), content }));
    await settle();

    expect(api.createListIdea).toHaveBeenCalledWith("c".repeat(32), content, { id: SHARE_ID, key: KEY });
    expect(api.updateListIdea).toHaveBeenNthCalledWith(1, "a".repeat(32), content, { id: SHARE_ID, key: KEY }, expect.any(Date));
    expect(api.updateListIdea).toHaveBeenNthCalledWith(2, "b".repeat(32), content, null, expect.any(Date));
    expect(result.current?.share.data?.id).toBe(SHARE_ID);
  });

  it("refuses edits to an ended shared list and adds new ideas to the account's own", async () => {
    const share = openShare(true);
    const { api, notify, result } = mount({ ideas: [idea("a".repeat(32), SHARE_ID)], share });

    act(() => result.current?.update.mutate({ id: "a".repeat(32), content }));
    await settle();
    act(() => result.current?.create.mutate({ id: "c".repeat(32), content }));
    await settle();

    expect(api.updateListIdea).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith("This shared list has ended.", "error");
    expect(api.createListIdea).toHaveBeenCalledWith("c".repeat(32), content, null);
  });

  it("never ends the account's own shared list to join its own invite", async () => {
    const share = openShare();
    const { api, notify, result } = mount({ ideas: [], share });
    const own = { id: "d".repeat(32), shareId: SHARE_ID, key: KEY, inviterName: "", inviterEmail: "ada@solace.test", expiresAt: at };

    act(() => result.sharing?.join.mutate(own));
    await settle();

    expect(api.endListShare).not.toHaveBeenCalled();
    expect(api.joinListShare).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith("This is your own invite link. Send it to the person you share with.", "error");
  });
});

describe("edits made while an earlier one is saving", () => {
  const first = idea("a".repeat(32), null);
  const other = idea("b".repeat(32), null);
  const withNote = (note: string) => ({ ...content, note });

  function mountSlow() {
    const mounted = mount({ ideas: [first, other], share: null });
    const saves: { resolve: () => void; reject: () => void }[] = [];
    let version = at.getTime();
    mounted.api.updateListIdea.mockImplementation(
      (id, saved) =>
        new Promise((resolve, reject) => {
          saves.push({
            resolve: () => resolve({ ...idea(id, null), content: saved, updatedAt: new Date((version += 1)) }),
            reject: () => reject(new Error("offline")),
          });
        }),
    );
    const note = (id: string) => mounted.result.current?.ideas.data?.find((item) => item.id === id)?.content?.note;
    const update = async (id: string, text: string) => {
      act(() => mounted.result.current?.update.mutate({ id, content: withNote(text) }));
      await settle();
    };
    const answer = async (kind: "resolve" | "reject") => {
      saves.shift()?.[kind]();
      await settle();
    };
    return { ...mounted, note, update, answer };
  }

  it("keeps the later edit on screen and saves it over the first one's version", async () => {
    const { api, note, update, answer } = mountSlow();
    await update(first.id, "one");
    await update(first.id, "one, two");
    await answer("resolve");
    expect(note(first.id)).toBe("one, two");

    await answer("resolve");
    expect(note(first.id)).toBe("one, two");
    expect(api.updateListIdea).toHaveBeenLastCalledWith(first.id, withNote("one, two"), null, new Date(at.getTime() + 1));
  });

  it("drops only the edit that failed", async () => {
    const { note, notify, update, answer } = mountSlow();
    await update(first.id, "never saved");
    await update(other.id, "saved");
    await answer("reject");
    expect(notify).toHaveBeenCalledTimes(1);
    expect([note(first.id), note(other.id)]).toEqual([undefined, "saved"]);

    await answer("resolve");
    expect([note(first.id), note(other.id)]).toEqual([undefined, "saved"]);
  });

  it("never brings a deleted idea back when its earlier edit is answered", async () => {
    const { api, result, update, answer } = mountSlow();
    api.deleteListIdea.mockImplementation(() => new Promise(() => undefined));
    await update(first.id, "one");
    act(() => result.current?.remove.mutate(first.id));
    await settle();
    await answer("resolve");
    expect(api.deleteListIdea).toHaveBeenCalledTimes(1);
    expect(result.current?.ideas.data?.map((item) => item.id)).toEqual([other.id]);
  });

  it("starts a read over that began before a save was answered", async () => {
    const { api, note, queryClient, update, answer } = mountSlow();
    api.listListIdeas.mockImplementationOnce(() => new Promise(() => undefined));
    await update(first.id, "one");
    act(() => void queryClient.invalidateQueries({ queryKey: LIST_IDEAS_QUERY_KEY }));
    api.listListIdeas.mockImplementation((held) => Promise.resolve({ ideas: held?.ideas ?? [], share: null }));
    await answer("resolve");
    expect(api.listListIdeas).toHaveBeenCalledTimes(2);
    expect(note(first.id)).toBe("one");
  });

  it("names a new day's planning at once, so an edit made meanwhile keeps it", async () => {
    const { queryClient, result } = mountSlow();
    const planner: { plan?: ReturnType<typeof useListPlan> } = {};
    const calendars = [{ id: "calendar", kind: "owned", isDefault: true }];
    const api = { getCalendars: () => Promise.resolve(calendars), updateListIdea: () => new Promise(() => undefined) };
    // Planning reads the calendars and saves the idea before anything else.
    const platform: ListsPlatform = { api: api as unknown as ListsApi, notify: jest.fn(), refreshSettings: jest.fn() };
    function Planner() {
      planner.plan = useListPlan(platform, { timezone: "UTC", defaultCalendarId: null });
      return null;
    }
    const planRoot = createRoot(document.createElement("div"));
    act(() => planRoot.render(<QueryClientProvider client={queryClient}><Planner /></QueryClientProvider>));
    act(() => planner.plan?.mutate({ id: first.id, content, draft: listPlanDraft(undefined, "UTC", at), plan: "9".repeat(32) }));
    await settle();
    expect(result.current?.ideas.data?.[0]?.content?.planned?.id).toBe("9".repeat(32));
    act(() => planRoot.unmount());
  });
});

describe("list sections", () => {
  it("shows a shared list's sections and saves a change sealed for that list", async () => {
    const { api, saveOwn, queryClient, result } = mount({ ideas: [], share: openShare(false, [hikes]) }, []);
    await settle();
    expect(result.sections?.sections.map((section) => section.label)).toEqual(["Hikes", "Dates", "Watch", "Play", "Cook"]);

    act(() => result.sections?.save((current) => changeListSection(current, "watch", { color: "violet" })));
    await settle();

    expect(saveOwn).not.toHaveBeenCalled();
    expect(api.saveListSections).toHaveBeenCalledTimes(1);
    const cached = queryClient.getQueryData<ListBoard>(LIST_IDEAS_QUERY_KEY);
    expect(cached?.share?.encryptedSettings).toBe("resealed");
    expect(cached?.share?.sections?.find((section) => section.id === "watch")?.color).toBe("violet");
  });

  it("keeps the account's own sections in its settings while nothing is shared", async () => {
    const { api, saveOwn, result } = mount({ ideas: [], share: null }, [hikes]);
    await settle();

    act(() => result.sections?.save((current) => changeListSection(current, hikes.id, { label: "Walks" })));
    await settle();

    expect(api.saveListSections).not.toHaveBeenCalled();
    expect(saveOwn.mock.calls[0]?.[0].map((section) => section.label)).toEqual(["Walks", "Dates", "Watch", "Play", "Cook"]);
  });

  it("re-reads the settings after a load that left an ended shared list", async () => {
    const { refreshSettings, queryClient } = mount({ ideas: [], share: null, leftShare: true });
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: LIST_IDEAS_QUERY_KEY });
    });
    expect(refreshSettings).toHaveBeenCalled();
  });
});

describe("refreshing old pictures", () => {
  const url = "https://store.steampowered.com/app/1145350/";
  const linked = {
    ...idea("a".repeat(32), null),
    content: { ...listContentFromTitle("Hades II", "play"), note: "Co-op night", source: { url }, image: `${LIST_IMAGE_PREFIX}b2xk` },
  } satisfies ListIdea;
  const sharper = `${LIST_IMAGE_PREFIX}bmV3`;

  function mountRefresh(version: number | undefined) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const board: ListBoard = { ideas: [linked, idea("b".repeat(32), null)], share: null };
    queryClient.setQueryData(LIST_IDEAS_QUERY_KEY, board);
    const api = {
      listListIdeas: jest.fn<ListsApi["listListIdeas"]>(() => Promise.resolve(board)),
      updateListIdea: jest.fn<ListsApi["updateListIdea"]>((id, saved) => Promise.resolve({ ...idea(id, null), content: saved })),
      previewListLink: jest.fn((link: string) => Promise.resolve({ url: link, image: sharper })),
      getUserSettings: jest.fn(() => Promise.resolve({ listPicturesVersion: version })),
      updateUserSettings: jest.fn((_update: unknown, _isCurrent?: () => boolean) => Promise.resolve({})),
    };
    // The refresh calls only these methods.
    const platform: ListsPlatform = { api: api as unknown as ListsApi, notify: jest.fn(), refreshSettings: jest.fn() };
    function Probe() {
      useListPicturesRefresh(platform, true);
      return null;
    }
    root = createRoot(document.createElement("div"));
    act(() => root?.render(<QueryClientProvider client={queryClient}><Probe /></QueryClientProvider>));
    return { api, queryClient };
  }

  it("swaps in each linked idea's sharper picture, keeps everything else and marks the account done", async () => {
    const { api, queryClient } = mountRefresh(LIST_PICTURES_VERSION - 1);
    await settle();
    await settle();

    expect(api.previewListLink).toHaveBeenCalledTimes(1);
    expect(api.updateListIdea).toHaveBeenCalledWith("a".repeat(32), { ...linked.content, image: sharper }, null, linked.updatedAt);
    expect(api.updateUserSettings).toHaveBeenCalledWith({ listPicturesVersion: LIST_PICTURES_VERSION }, expect.any(Function));
    const cached = queryClient.getQueryData<ListBoard>(LIST_IDEAS_QUERY_KEY);
    expect(cached?.ideas[0]?.content?.note).toBe("Co-op night");
    expect(cached?.ideas[0]?.content?.image).toBe(sharper);
  });

  it("reads no links once the account has this version's pictures", async () => {
    const { api } = mountRefresh(LIST_PICTURES_VERSION);
    await settle();

    expect(api.previewListLink).not.toHaveBeenCalled();
    expect(api.updateListIdea).not.toHaveBeenCalled();
  });

  it("reapplies a delayed picture to the latest partner edit after a version conflict", async () => {
    const { api, queryClient } = mountRefresh(LIST_PICTURES_VERSION - 1);
    const fresh = { ...linked, updatedAt: new Date(linked.updatedAt.getTime() + 1), content: { ...linked.content, note: "Partner's new note" } };
    api.listListIdeas.mockResolvedValue({ ideas: [fresh], share: null });
    api.updateListIdea.mockRejectedValueOnce({ statusCode: 409, error: "Conflict", message: "Idea changed" });
    await settle();
    await settle();
    expect(api.updateListIdea).toHaveBeenLastCalledWith(linked.id, { ...fresh.content, image: sharper }, null, fresh.updatedAt);
    expect(queryClient.getQueryData<ListBoard>(LIST_IDEAS_QUERY_KEY)?.ideas[0]?.content?.note).toBe("Partner's new note");
  });

  it("drops a delayed picture when the source link changed during a conflict", async () => {
    const { api } = mountRefresh(LIST_PICTURES_VERSION - 1);
    api.listListIdeas.mockResolvedValue({ ideas: [{ ...linked, content: { ...linked.content, source: { url: "https://example.com/changed" } } }], share: null });
    api.updateListIdea.mockRejectedValueOnce({ statusCode: 409, error: "Conflict", message: "Idea changed" });
    await settle();
    await settle();
    expect(api.updateListIdea).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a page the API could not read", { error: "Validation Error", message: "That page could not be read.", statusCode: 400 }, true],
    ["a rate-limited read", { error: "Too Many Requests", message: "Slow down.", statusCode: 429 }, false],
    ["a dropped connection", new TypeError("Failed to fetch"), false],
  ])("after %s, marks the account done only when that read cannot succeed later", async (_case, failure, done) => {
    const { api } = mountRefresh(LIST_PICTURES_VERSION - 1);
    api.previewListLink.mockImplementation(() => Promise.reject(failure));
    await settle();
    await settle();

    expect(api.updateListIdea).not.toHaveBeenCalled();
    expect(api.updateUserSettings).toHaveBeenCalledTimes(done ? 1 : 0);
  });

  it("leaves an idea whose picture did not change untouched", async () => {
    const { api } = mountRefresh(LIST_PICTURES_VERSION - 1);
    api.previewListLink.mockImplementation((link: string) => Promise.resolve({ url: link, image: `${LIST_IMAGE_PREFIX}b2xk` }));
    await settle();
    await settle();

    expect(api.updateListIdea).not.toHaveBeenCalled();
    expect(api.updateUserSettings).toHaveBeenCalledTimes(1);
  });
});
