/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import { DEFAULT_LIST_SECTIONS, type ListIdea, type ListItemContent } from "@workspace/calendar-core";

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/hooks/use-lists", () => ({
  deleteListIdea: jest.fn(),
  useListWhereToWatch: () => ({ isPending: false, isSuccess: true, isError: false, data: [] }),
  useListsPreferences: () => ({ preferences: {} }),
}));
jest.mock("../../components/lists/list-tile", () => ({ ListPicture: () => null, UnavailableIdea: () => null }));
jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, onNavigate, ...rest }: { href: string; onNavigate?: () => void } & React.ComponentProps<"a">) => (
    <a
      href={String(href)}
      onClick={(event) => {
        event.preventDefault();
        onNavigate?.();
      }}
      {...rest}
    />
  ),
}));

import { ListDetail } from "../../components/lists/list-detail";
import { takeNewEventSeed } from "../../lib/new-event-seed";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mutate = jest.fn();
const lists = { update: { mutate } } as unknown as Parameters<typeof ListDetail>[0]["lists"]; // A stand-in with only the write the panel makes.
const vacation = "c".repeat(32);

const idea = (content: Partial<ListItemContent>): ListIdea => ({
  id: "a".repeat(32),
  shareId: null,
  createdAt: new Date("2026-12-01T10:00:00Z"),
  updatedAt: new Date("2026-12-01T10:00:00Z"),
  content: { v: 1, kind: vacation, stage: "idea", title: "Japan", links: [], ingredients: [], steps: [], ...content },
});

const saved = () => (mutate.mock.calls.at(-1)?.[0] as { content: ListItemContent } | undefined)?.content;
const byLabel = <T extends HTMLElement>(label: string) => document.querySelector<T>(`[aria-label="${label}"]`);
const button = (text: string) => Array.from(document.querySelectorAll<HTMLElement>("button, [role=menuitem]")).find((item) => item.textContent?.startsWith(text));

function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const key = (target: Element | null | undefined, init: KeyboardEventInit) =>
  act(() => void target?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init })));

describe("ListDetail", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (value: ListIdea) => act(() => root.render(<ListDetail idea={value} lists={lists} sections={DEFAULT_LIST_SECTIONS} onClose={() => {}} onOpenSettings={() => {}} />));

  beforeEach(() => {
    mutate.mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("adds a block from Add and saves a place typed into it", () => {
    render(idea({}));
    expect(byLabel("Add a place")).toBeNull();
    key(button("Add"), { key: "Enter" });
    act(() => button("Places")?.click());
    const field = byLabel<HTMLInputElement>("Add a place");
    if (!field) throw new Error("no place field");
    type(field, "Fushimi Inari Taisha, Kyoto");
    key(field, { key: "Enter" });
    expect(saved()?.places).toEqual([{ name: "Fushimi Inari Taisha", area: "Kyoto" }]);
  });

  it("shows the blocks an idea already holds", () => {
    render(idea({ todos: [{ text: "Book a ryokan", done: false }], when: "Next spring" }));
    expect(byLabel("Add something to do")).not.toBeNull();
    expect(document.querySelector<HTMLInputElement>('input[aria-label="When"]')?.value).toBe("Next spring");
    expect(byLabel("Add a place")).toBeNull();
  });

  it("leaves a date's day and cost to its plan", () => {
    render(idea({ kind: "date" }));
    key(button("Add"), { key: "Enter" });
    expect(button("Budget")).toBeUndefined();
    expect(button("When")).toBeUndefined();
    expect(button("Places")).toBeDefined();
  });

  it("saves a date's place from its plan and schedules it as a new event", () => {
    render(idea({ kind: "date", title: "Picnic" }));
    const where = document.querySelector<HTMLInputElement>('input[placeholder="Add a place"]');
    if (!where) throw new Error("no place field");
    act(() => where.focus());
    type(where, " Vondelpark ");
    act(() => where.blur());
    expect(saved()?.place).toBe("Vondelpark");

    render(idea({ kind: "date", title: "Picnic", place: "Vondelpark" }));
    const schedule = Array.from(document.querySelectorAll("a")).find((link) => link.textContent === "Schedule");
    expect(schedule?.getAttribute("href")).toBe("/calendar");
    act(() => schedule?.click());
    expect(takeNewEventSeed()).toEqual({ title: "Picnic", location: "Vondelpark" });
  });

  it("names the stage beside the section and leaves moving it to the board", () => {
    render(idea({ kind: "cook", stage: "doing" }));
    const label = container.querySelector("p");
    expect(label?.textContent).toBe("CookStage: Doing");
    expect(byLabel("Stage")).toBeNull();
    expect(button("Done")).toBeUndefined();
  });

  it("saves the title on one line and keeps it when emptied", () => {
    render(idea({}));
    const title = byLabel<HTMLTextAreaElement>("Title");
    if (!title) throw new Error("no title");
    act(() => title.focus());
    type(title, "  Japan \n in spring ");
    act(() => title.blur());
    expect(saved()?.title).toBe("Japan in spring");
    mutate.mockClear();
    act(() => title.focus());
    type(title, "   ");
    act(() => title.blur());
    expect(mutate).not.toHaveBeenCalled();
    expect(title.value).toBe("Japan");
  });
});
