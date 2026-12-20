/** @jest-environment jsdom */

import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CalendarApiService, HttpClient } from "@workspace/calendar-client";
import { useListIdeas, type ListsPlatform } from "@workspace/calendar-client/use-lists";
import {
  DEFAULT_LIST_SECTIONS,
  LIST_IDEAS_QUERY_KEY,
  listContentFromTitle,
  type ListBoard,
  type ListIdea,
  type ListItemContent,
} from "@workspace/calendar-core";
import { ListDetail } from "@/components/lists/list-detail";
import { DoingList } from "@/components/lists/lists-sidebar";

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
jest.mock("@workspace/ui/components/calendar", () => ({ getEventColorStyles: () => ({}) }));
jest.mock("@/hooks/use-lists", () => ({
  useListsPreferences: () => ({ preferences: { country: "", animeSite: "", watchSite: "" } }),
  useListWhereToWatch: () => ({ data: null }),
}));
jest.mock("@/components/event-editor/event-editor-datetime-fields", () => ({}));
jest.mock("@/components/event-editor/event-editor-styles", () => ({}));
jest.mock("@/components/lists/place-field", () => ({}));
jest.mock("@workspace/ui/components/ui/autocompletetimepicker", () => ({}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const id = "a".repeat(32);
const show: ListItemContent = { ...listContentFromTitle("Harbour Lights", "watch"), stage: "doing", progress: { current: 0, total: 4 } };
const idea: ListIdea = { id, shareId: null, content: show, createdAt: new Date(0), updatedAt: new Date(1) };
const notify = jest.fn();
const saves: { content: ListItemContent; expected: Date; finish: () => void; fail: () => void }[] = [];
let client: QueryClient;
let root: Root;
let container: HTMLDivElement;

function Board({ platform }: { platform: ListsPlatform }) {
  const lists = useListIdeas(platform, true);
  const [selected, setSelected] = useState<string | null>(null);
  const ideas = lists.ideas.data ?? [];
  const active = ideas.find((item) => item.id === selected);
  return (
    <>
      <DoingList ideas={ideas} kind={null} sections={DEFAULT_LIST_SECTIONS} onOpen={setSelected} />
      {active ? (
        <ListDetail
          idea={active}
          lists={{ ...lists, enabled: true, state: "ready", retry: jest.fn() }}
          sections={DEFAULT_LIST_SECTIONS}
          onClose={() => setSelected(null)}
          onOpenSettings={jest.fn()}
        />
      ) : null}
    </>
  );
}

beforeEach(async () => {
  jest.useFakeTimers();
  notify.mockClear();
  saves.length = 0;
  let stored = idea;
  const api = new CalendarApiService(new HttpClient({ baseURL: "https://api.solace.test" }));
  jest.spyOn(api, "listListIdeas").mockImplementation(async () => ({ ideas: [stored], share: null }));
  jest.spyOn(api, "updateListIdea").mockImplementation((_id, content, _share, expected) =>
    new Promise<ListIdea>((resolve, reject) => {
      saves.push({
        content,
        expected,
        finish: () => {
          stored = { ...stored, content, updatedAt: new Date(expected.getTime() + 1) };
          resolve(stored);
        },
        fail: () => reject(new Error("Save failed")),
      });
    }),
  );
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData<ListBoard>(LIST_IDEAS_QUERY_KEY, { ideas: [stored], share: null });
  container = document.createElement("div");
  root = createRoot(container);
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <Board platform={{ api, notify, refreshSettings: jest.fn() }} />
    </QueryClientProvider>,
  ));
});

afterEach(() => {
  act(() => root.unmount());
  client.clear();
  jest.useRealTimers();
});

function button(direction: "more" | "less") {
  const control = container.querySelector<HTMLButtonElement>(`[aria-label="One ${direction} episode of Harbour Lights"]`);
  if (!control) throw new Error(`Missing ${direction} button`);
  return control;
}

async function change(action: () => void | Promise<void>) {
  await act(async () => {
    await action();
    await jest.advanceTimersByTimeAsync(1);
  });
}

async function openShow() {
  const tile = container.querySelector<HTMLButtonElement>("li button");
  if (!tile) throw new Error("Missing show");
  await change(() => tile.click());
}

it("only shows episode controls after opening a show and keeps the count on the closed row", async () => {
  expect(container.querySelectorAll("button")).toHaveLength(1);
  expect(container.querySelector('[aria-label*="episode of"]')).toBeNull();
  await openShow();
  expect(saves).toHaveLength(0);
  expect(button("less").disabled).toBe(true);
  await change(() => button("more").click());
  await change(() => container.querySelector<HTMLButtonElement>('[aria-label="Close idea"]')?.click());
  expect(container.querySelector('[aria-label*="episode of"]')).toBeNull();
  expect(container.textContent).toContain("1 of 4 episodes");
  await openShow();
  await change(() => button("less").click());
  expect(container.textContent).toContain("0 of 4 episodes");
  await change(() => saves[0]?.finish());
  await change(() => saves[1]?.finish());
  expect(saves.map((save) => save.content.progress?.current)).toEqual([1, 0]);
});

it("opens anime with no total on Progress and keeps episode controls off films", async () => {
  const film = { ...show, title: "Lighthouse", source: { mediaType: "Movie", url: "https://example.com/film" } };
  const anime = { ...show, anime: true, progress: undefined };
  await change(() => {
    client.setQueryData<ListBoard>(LIST_IDEAS_QUERY_KEY, {
      ideas: [{ ...idea, content: anime }, { ...idea, id: "b".repeat(32), content: film }],
      share: null,
    });
  });
  await openShow();
  expect(button("less").disabled).toBe(true);
  expect(button("more").disabled).toBe(false);
  await change(() => container.querySelectorAll<HTMLButtonElement>("li button")[1]?.click());
  expect(container.querySelector<HTMLTextAreaElement>('[aria-label="Title"]')?.value).toBe("Lighthouse");
  expect(container.querySelector('[aria-label*="episode of"]')).toBeNull();
  expect(saves).toHaveLength(0);
});

it("counts every tap before a render and keeps the latest count through earlier replies", async () => {
  await openShow();
  await change(() => button("more").click());
  await change(() => {
    button("more").click();
    button("more").click();
  });
  expect(container.textContent).toContain("3 of 4 episodes");
  expect(saves).toHaveLength(1);
  await change(() => client.invalidateQueries({ queryKey: LIST_IDEAS_QUERY_KEY, exact: true }));
  expect(container.textContent).toContain("3 of 4 episodes");
  await change(() => saves[0]?.finish());
  expect(container.textContent).toContain("3 of 4 episodes");
  expect(saves.map((save) => [save.content.progress?.current, save.expected.getTime()])).toEqual([[1, 1], [3, 2]]);
  await change(() => saves[1]?.finish());
  await change(() => client.invalidateQueries({ queryKey: LIST_IDEAS_QUERY_KEY, exact: true }));
  expect(container.textContent).toContain("3 of 4 episodes");
});

it("removes one watched episode directly, stops at both ends and keeps the show open", async () => {
  await openShow();
  expect(button("less").disabled).toBe(true);
  await change(() => {
    for (let i = 0; i < 6; i++) button("more").click();
  });
  expect(button("more").disabled).toBe(true);
  expect(container.textContent).toContain("4 of 4 episodes");
  await change(() => button("less").click());
  expect(container.textContent).toContain("3 of 4 episodes");
  expect(button("more").disabled).toBe(false);
  expect(container.querySelector('[aria-label="Close idea"]')).not.toBeNull();
  await change(() => saves[0]?.finish());
  await change(() => saves[1]?.finish());
  await change(() => client.invalidateQueries({ queryKey: LIST_IDEAS_QUERY_KEY, exact: true }));
  expect(container.textContent).toContain("3 of 4 episodes");
});

it("returns to the last saved count and reports a failed removal", async () => {
  await openShow();
  await change(() => button("more").click());
  await change(() => button("less").click());
  await change(() => saves[0]?.finish());
  expect(container.textContent).toContain("0 of 4 episodes");
  await change(() => saves[1]?.fail());
  expect(container.textContent).toContain("1 of 4 episodes");
  expect(notify).toHaveBeenCalledWith(expect.any(String), "error");
});

it("does not restore a removed idea when its earlier episode save returns", async () => {
  await openShow();
  await change(() => button("more").click());
  await change(() => {
    client.setQueryData<ListBoard>(LIST_IDEAS_QUERY_KEY, { ideas: [], share: null });
  });
  expect(saves).toHaveLength(1);
  await change(() => saves[0]?.finish());
  expect(container.textContent).toContain("Nothing in progress.");
});
