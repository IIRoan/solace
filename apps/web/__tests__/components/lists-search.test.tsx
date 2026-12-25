/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import { DEFAULT_LIST_SECTIONS, LIST_SEARCH_LABEL, newListSection, type ListSearchResult } from "@workspace/calendar-core";

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));

const mockAddTitle = jest.fn();
const mockAddResult = jest.fn();
const mockListSearch = jest.fn();
let mockResults: ListSearchResult[] = [];
let mockSearching = false;
const mockSites = () => [
  { source: "imdb", label: "IMDb", done: true },
  { source: "steam", label: "Steam", done: !mockSearching },
];

jest.mock("@/hooks/use-lists", () => ({
  useListSearch: (...args: unknown[]) => {
    mockListSearch(...args);
    return { results: mockResults, sites: mockSites(), searching: mockSearching, message: null };
  },
  useAddListIdea: () => ({ adding: null, addResult: mockAddResult, addLink: jest.fn(), addTitle: mockAddTitle }),
}));
jest.mock("@/components/lists/list-tile", () => ({ ListPicture: () => null }));

import { ListsSearch } from "@/components/lists/lists-search";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const vacation = newListSection("Vacation", DEFAULT_LIST_SECTIONS[0]?.color ?? "", "plane");
const sections = [...DEFAULT_LIST_SECTIONS, vacation];
const lists = { enabled: true } as Parameters<typeof ListsSearch>[0]["lists"];
const film: ListSearchResult = {
  image: null,
  kind: "watch",
  mediaType: "Film",
  score: null,
  site: "IMDb",
  title: "Japan Story",
  url: "https://www.imdb.com/title/tt0000001/",
  year: 2001,
};

const field = () => document.querySelector<HTMLInputElement>('input[role="combobox"]');
const button = (label: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (item) => item.getAttribute("aria-label") === label || item.textContent === label,
  );

function type(value: string) {
  const input = field();
  if (!input) throw new Error("no field");
  act(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const press = (init: KeyboardEventInit) =>
  act(() => void field()?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init })));

describe("ListsSearch", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mockResults = [];
    mockSearching = false;
    mockAddTitle.mockClear();
    mockAddResult.mockClear();
    mockListSearch.mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<ListsSearch lists={lists} kind={vacation.id} sections={sections} />));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("adds typed text to the section in view with Enter when nothing matched", () => {
    type("Japan");
    expect(button("Add “Japan” to Vacation")).toBeDefined();
    press({ key: "Enter" });
    expect(mockAddTitle).toHaveBeenCalledWith("Japan", vacation.id);
  });

  it("searches only after the explicit action and keeps subsequent edits private", () => {
    type("Private plan");
    expect(mockListSearch).toHaveBeenLastCalledWith("Private plan", vacation.id, false);
    act(() => button(LIST_SEARCH_LABEL)?.click());
    expect(mockListSearch).toHaveBeenLastCalledWith("Private plan", vacation.id, true);
    type("Another private plan");
    expect(mockListSearch).toHaveBeenLastCalledWith("Another private plan", vacation.id, false);
    press({ key: "Enter" });
    expect(mockAddTitle).toHaveBeenCalledWith("Another private plan", vacation.id);
    expect(mockListSearch).toHaveBeenLastCalledWith("", vacation.id, false);
  });

  it("wraps the highlighted result in both directions", () => {
    const second = { ...film, title: "Second Story", url: "https://www.imdb.com/title/tt0000002/" };
    mockResults = [film, second];
    type("Story");
    press({ key: "ArrowDown" });
    press({ key: "ArrowDown" });
    press({ key: "Enter" });
    expect(mockAddResult).toHaveBeenLastCalledWith(film);
    type("Story");
    press({ key: "ArrowUp" });
    press({ key: "Enter" });
    expect(mockAddResult).toHaveBeenLastCalledWith(second);
  });

  it("keeps Enter for results, Shift+Enter and the bar for the text, and lets the chip pick the section", () => {
    mockResults = [film];
    type("Japan");
    press({ key: "Enter", shiftKey: true });
    expect(mockAddTitle).toHaveBeenLastCalledWith("Japan", vacation.id);

    type("Japan");
    act(() => button("Section: Vacation")?.click());
    act(() => button("Watch")?.click());
    act(() => button("Add “Japan” to Watch")?.click());
    expect(mockAddTitle).toHaveBeenLastCalledWith("Japan", "watch");

    type("Japan");
    press({ key: "Enter" });
    expect(mockAddResult).toHaveBeenCalledWith(film);
  });

  it("credits BoardGameGeek with its linked logo only beside its games", () => {
    const credit = () => document.querySelector<HTMLAnchorElement>('a[href="https://boardgamegeek.com"]');
    mockResults = [film];
    type("Japan");
    expect(credit()).toBeNull();
    mockResults = [film, { ...film, kind: "play", site: "BoardGameGeek", title: "Japan Game", url: "https://boardgamegeek.com/boardgame/7" }];
    type("Japan game");
    expect(credit()?.querySelector("img")?.alt).toBe("Powered by BoardGameGeek");
  });

  it("shows which sites have answered and waits for a first result before Enter adds anything", () => {
    mockSearching = true;
    type("Japan");
    act(() => button(LIST_SEARCH_LABEL)?.click());
    const chips = Array.from(document.querySelectorAll('[aria-label="Sites searched"] li'), (chip) => chip.textContent);
    expect(chips).toEqual(["IMDb, answered", "Steam, searching"]);
    press({ key: "Enter" });
    expect(mockAddTitle).not.toHaveBeenCalled();
    expect(mockAddResult).not.toHaveBeenCalled();
  });
});
