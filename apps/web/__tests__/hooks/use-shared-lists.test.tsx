/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import {
  LIST_IDEAS_QUERY_KEY,
  changeListSection,
  listContentFromTitle,
  resolveListSections,
  type ListBoard,
  type ListIdea,
  type ListSection,
  type ListShareView,
} from "@workspace/calendar-core";
import {
  useListIdeas,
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
    await new Promise((resolve) => setTimeout(resolve, 0));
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
    expect(api.updateListIdea).toHaveBeenNthCalledWith(1, "a".repeat(32), content, { id: SHARE_ID, key: KEY });
    expect(api.updateListIdea).toHaveBeenNthCalledWith(2, "b".repeat(32), content, null);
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
