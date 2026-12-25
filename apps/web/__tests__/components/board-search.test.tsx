/** @jest-environment jsdom */

import React, { act, useRef } from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import { DEFAULT_LIST_SECTIONS, listContentFromTitle, type ListIdea, type ListItemContent } from "@workspace/calendar-core";

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
let mockShortcuts = true;
jest.mock("@/hooks/use-settings", () => ({ useSettings: () => ({ settings: { keyboardShortcuts: mockShortcuts } }) }));

import { BoardSearchButton, BoardSearchField, FoundIdeas, useBoardSearch } from "@/components/lists/board-search";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const idea = (id: string, title: string, content: Partial<ListItemContent>): ListIdea => ({
  id,
  shareId: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  content: { ...listContentFromTitle(title, content.kind ?? "date"), ...content },
});
const ideas = [
  idea("dinner", "Dinner", { note: "Somewhere by the harbour" }),
  idea("lights", "Harbour Lights", { kind: "watch", stage: "done" }),
  idea("train", "Night Train", { kind: "watch", stage: "next" }),
  { ...idea("sealed", "", {}), content: null },
];
const onOpen = jest.fn();
const onShowAll = jest.fn();
let container: HTMLDivElement;
let root: Root;

function Board({ kind = null }: { kind?: string | null }) {
  const areaRef = useRef<HTMLDivElement>(null);
  const search = useBoardSearch(ideas, kind, DEFAULT_LIST_SECTIONS, areaRef);
  return (
    <>
      {search.text === null ? null : <BoardSearchField search={search} label="Search your lists" />}
      <BoardSearchButton search={search} label="Search your lists" />
      <div ref={areaRef}>
        {search.query ? (
          <FoundIdeas search={search} sectionLabel={kind ? "Cook" : null} sections={DEFAULT_LIST_SECTIONS} selectedId={null} actions={{ onOpen, onSave: jest.fn(), onDelete: jest.fn() }} onShowAll={onShowAll} />
        ) : (
          <p>The whole board</p>
        )}
      </div>
    </>
  );
}

const field = () => container.querySelector<HTMLInputElement>('input[aria-label="Search your lists"]');
const tiles = () => [...container.querySelectorAll<HTMLElement>("[data-idea-id]")];
const press = (target: EventTarget | null, key: string) => act(() => void target?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
const click = (element: Element | null | undefined) => act(() => (element as HTMLElement | null)?.click());
const type = (value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field(), value);
    field()?.dispatchEvent(new Event("input", { bubbles: true }));
  });
const render = (kind: string | null = null) => act(() => root.render(<Board kind={kind} />));

beforeEach(() => {
  Element.prototype.scrollTo = jest.fn() as unknown as typeof Element.prototype.scrollTo; // jsdom has no element scrolling.
  mockShortcuts = true;
  jest.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  render();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("narrows the board's own tiles as you type, names first and finished ideas included, saying why each was found", () => {
  click(container.querySelector("button"));
  expect(document.activeElement).toBe(field());
  expect(container.textContent).toContain("The whole board");
  type("harbour");
  expect(tiles().map((tile) => tile.dataset.ideaId)).toEqual(["lights", "dinner"]);
  expect(tiles()[0]?.textContent).toContain("Watch · Done");
  expect(tiles()[1]?.textContent).toContain("Note: Somewhere by the harbour");
  expect([...container.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["Harbour", "harbour"]);
  expect(container.querySelector('[role="status"]')?.textContent).toBe("2 ideas");
  type("lighthouse");
  expect(container.textContent).toContain("Nothing in your lists matches “lighthouse”.");
});

it("opens with /, goes to the first idea with Enter and gives the board back with Escape", () => {
  press(document.body, "/");
  type("harbour");
  press(field(), "Enter");
  click(document.activeElement);
  expect(onOpen).toHaveBeenCalledWith("lights");
  press(field(), "Escape");
  expect(field()).toBeNull();
  expect(container.textContent).toContain("The whole board");
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Search your lists");
});

it("searches the section in view and offers the other lists when only they hold it", () => {
  render("cook");
  press(document.body, "/");
  type("harbour");
  expect(container.textContent).toContain("Nothing in Cook matches “harbour”.");
  click([...container.querySelectorAll("button")].find((button) => button.textContent === "Show 2 ideas in your other lists"));
  expect(onShowAll).toHaveBeenCalled();
});

it("leaves / alone when keyboard shortcuts are off", () => {
  mockShortcuts = false;
  render("watch");
  press(document.body, "/");
  expect(field()).toBeNull();
});
