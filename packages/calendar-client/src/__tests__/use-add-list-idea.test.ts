/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, jest } from "@jest/globals";
import { DEFAULT_LIST_SECTIONS, type ListItemContent, type ListLinkPreview, type ListSearchResult } from "@workspace/calendar-core";

import { useAddListIdea, type ListsPlatform } from "../use-lists";

// The package root pulls in mail crypto, which needs a TextEncoder jsdom lacks.
jest.mock("@workspace/calendar-core", () => ({
  ...jest.requireActual<object>("@workspace/calendar-core/lists"),
  ...jest.requireActual<object>("@workspace/calendar-core/lists-watch"),
  ...jest.requireActual<object>("@workspace/calendar-core/lists-sections"),
  ...jest.requireActual<object>("@workspace/calendar-core/content-encryption"),
  getErrorMessage: (_error: unknown, fallback: string) => fallback,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const result: ListSearchResult = {
  kind: "watch",
  title: "Harbour Lights",
  url: "https://myanimelist.net/anime/1/",
  site: "MyAnimeList",
  mediaType: "Anime",
  year: 2024,
  score: 8.1,
  image: null,
};

const preview: ListLinkPreview = {
  url: result.url,
  title: "Harbour Lights",
  siteName: "MyAnimeList",
  source: "myanimelist",
  kind: "watch",
  episodes: 12,
  ingredients: [],
  description: "A lighthouse keeper's year.",
  image: null,
  mediaType: "TV",
  runtimeMinutes: null,
  score: 8.1,
  servings: null,
  year: 2024,
  imdbId: null,
  englishTitle: null,
  anime: true,
  related: [],
  steps: [],
};

type Created = { id: string; content: ListItemContent };

async function render(previewListLink: (url: string) => Promise<ListLinkPreview>) {
  const notify = jest.fn<ListsPlatform["notify"]>();
  const create = jest.fn<(idea: Created) => void>();
  const remove = jest.fn<(id: string) => void>();
  // The hook reads only these members, so partial fakes stand in for the API and the mutations.
  const platform = { api: { previewListLink }, notify } as unknown as ListsPlatform;
  const lists = { create: { mutate: create }, remove: { mutate: remove } } as unknown as Parameters<typeof useAddListIdea>[1];
  const latest: { add?: ReturnType<typeof useAddListIdea> } = {};
  function Probe() {
    latest.add = useAddListIdea(platform, lists, DEFAULT_LIST_SECTIONS);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(React.createElement(Probe)));
  const add = () => {
    if (!latest.add) throw new Error("The probe has not rendered");
    return latest.add;
  };
  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  return { add, settle, notify, create, remove, unmount: () => act(() => root.unmount()) };
}

it("adds both of two results picked quickly, read from their pages", async () => {
  const probe = await render(async () => preview);
  act(() => probe.add().addResult(result));
  act(() => probe.add().addResult({ ...result, url: "https://myanimelist.net/anime/2/", title: "Second" }));
  await probe.settle();

  expect(probe.create).toHaveBeenCalledTimes(2);
  const [first] = probe.create.mock.calls[0] as [Created];
  expect(first.id).toMatch(/^[0-9a-f]{32}$/);
  expect(first.content).toMatchObject({ kind: "watch", title: "Harbour Lights", progress: { current: 0, total: 12 } });
  expect(probe.add().adding).toBeNull();
  probe.unmount();
});

it("adds a result as found when its page cannot be read, and Undo removes it", async () => {
  const probe = await render(async () => Promise.reject(new Error("offline")));
  act(() => probe.add().addResult(result));
  await probe.settle();

  const [created] = probe.create.mock.calls[0] as [Created];
  expect(created.content).toMatchObject({ title: "Harbour Lights", source: { site: "MyAnimeList" } });
  const [message, kind, undo] = probe.notify.mock.calls[0] ?? [];
  expect([message, kind]).toEqual(["Harbour Lights added to Watch", "success"]);
  undo?.();
  expect(probe.remove).toHaveBeenCalledWith(created.id);
  probe.unmount();
});

it("adds nothing for a link that cannot be read and says so", async () => {
  const probe = await render(async () => Promise.reject(new Error("offline")));
  act(() => probe.add().addLink("https://example.com/missing", "date"));
  expect(probe.add().adding).toBe("https://example.com/missing");
  await probe.settle();

  expect(probe.create).not.toHaveBeenCalled();
  expect(probe.notify).toHaveBeenCalledWith("That link could not be read.", "error");
  probe.unmount();
});

it("adds typed text straight away in the kind chosen", async () => {
  const previewListLink = jest.fn(async () => preview);
  const probe = await render(previewListLink);
  act(() => probe.add().addTitle("  Picnic in the dunes ", "date"));

  expect(previewListLink).not.toHaveBeenCalled();
  expect((probe.create.mock.calls[0] as [Created])[0].content).toMatchObject({ kind: "date", title: "Picnic in the dunes" });
  probe.unmount();
});
