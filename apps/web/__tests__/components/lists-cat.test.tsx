/** @jest-environment jsdom */

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { useListCat as mockUseListCat, type ListsPlatform } from "@workspace/calendar-client/use-lists";
import { DEFAULT_LIST_SECTIONS, LIST_CAT_VERDICT, listContentFromTitle, type ListIdea, type ListItemContent, type ListStage } from "@workspace/calendar-core";
import { CatRoom } from "@/components/lists/list-cat";

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
jest.mock("@workspace/ui/components/calendar", () => ({ getEventColorStyles: () => ({}) }));
jest.mock("@/hooks/use-lists", () => ({
  useListCat: (...args: [Parameters<typeof mockUseListCat>[1], string | null, typeof DEFAULT_LIST_SECTIONS]) =>
    mockUseListCat({ notify: mockNotify } as Partial<ListsPlatform> as ListsPlatform, ...args),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mockNotify = jest.fn<ListsPlatform["notify"]>();
const mutate = jest.fn<(change: { id: string; content: ListItemContent }) => void>();
const onClose = jest.fn();
const onOpen = jest.fn<(id: string) => void>();
let root: Root;
let container: HTMLDivElement;

const idea = (title: string, stage: ListStage, mediaType?: string): ListIdea => ({
  id: title,
  shareId: null,
  content: { ...listContentFromTitle(title, "watch"), stage, ...(mediaType ? { source: { url: "https://example.com/", mediaType } } : {}) },
  createdAt: new Date(0),
  updatedAt: new Date(0),
});

/** jsdom has no WAAPI, so the scene is at its end as soon as it mounts. */
async function wake(ideas: ListIdea[]) {
  const lists = { ideas: { data: ideas }, update: { mutate } } as object as Parameters<typeof CatRoom>[0]["lists"];
  await act(async () => root.render(<CatRoom lists={lists} section={null} sections={DEFAULT_LIST_SECTIONS} onOpen={onOpen} onClose={onClose} />));
}
const button = (label: string) => Array.from(container.querySelectorAll("button")).find((item) => item.textContent === label);
const press = (label: string) => act(async () => button(label)?.click());

beforeEach(() => {
  jest.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

it("names its pick to a screen reader, moves it to Up next and can undo that", async () => {
  const ideas = [idea("Harbour Lights", "idea"), idea("Paper Lanterns", "idea")];
  await wake(ideas);
  const said = container.querySelector("[role=status]")?.textContent ?? "";
  expect(said).toContain(LIST_CAT_VERDICT);
  const pick = ideas.find(({ id }) => said.endsWith(id));
  if (!pick?.content) throw new Error(`No idea named in "${said}"`);

  await press("Put it in Up next");
  expect(mutate).toHaveBeenCalledWith({ id: pick.id, content: expect.objectContaining({ stage: "next" }) });
  expect(onClose).toHaveBeenCalledTimes(1);

  const [message, kind, undo] = mockNotify.mock.calls[0] ?? [];
  expect([message, kind]).toEqual([`${pick.id} is in Up next.`, "success"]);
  undo?.();
  expect(mutate).toHaveBeenLastCalledWith({ id: pick.id, content: pick.content });
});

it("starts an idea that was already in Up next", async () => {
  await wake([idea("Harbour Lights", "next"), idea("Paper Lanterns", "next")]);
  await press("Start it now");
  expect(mutate).toHaveBeenCalledWith(expect.objectContaining({ content: expect.objectContaining({ stage: "doing" }) }));
});

it("picks another idea when asked again", async () => {
  await wake([idea("Harbour Lights", "idea"), idea("Paper Lanterns", "idea")]);
  const before = container.querySelector("[role=status]")?.textContent;
  await press("Ask again");
  expect(container.querySelector("[role=status]")?.textContent).toContain(LIST_CAT_VERDICT);
  expect(container.querySelector("[role=status]")?.textContent).not.toBe(before);
});

const said = () => container.querySelector("[role=status]")?.textContent ?? "";
const pill = () => container.querySelector<HTMLButtonElement>("[aria-haspopup=dialog]");
const panel = () => container.querySelector("[role=dialog]");
const chip = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("[aria-pressed]")).find((item) => item.textContent?.startsWith(label));
const choose = (label: string) => act(async () => chip(label)?.click());
const unfold = () => act(async () => pill()?.click());

it("keeps to a kind and a stage chosen in the panel, also when asked again", async () => {
  const wanted = [idea("Harbour Lights", "next", "Movie"), idea("Paper Lanterns", "next", "Film")];
  await wake([...wanted, idea("Ember", "idea", "Movie"), ...["Tide", "Moss", "Flint"].map((title) => idea(title, "next", "TV series"))]);
  expect(pill()?.textContent).toContain("All");
  expect(panel()?.hasAttribute("inert")).toBe(true);
  await unfold();
  expect(panel()?.hasAttribute("inert")).toBe(false);
  expect(document.activeElement).toBe(chip("Any"));
  await choose("Movies");
  expect(chip("Up next")?.textContent).toBe("Up next2");
  expect(chip("On hold")?.disabled).toBe(true);
  await choose("Up next");
  await press("Pick from 2");
  expect(panel()?.hasAttribute("inert")).toBe(true);
  expect(document.activeElement).toBe(pill());
  expect(pill()?.textContent).toContain("MoviesUp next");
  for (let round = 0; round < 6; round++) {
    expect(wanted.some(({ id }) => said().endsWith(id))).toBe(true);
    await press("Ask again");
  }
});

it("asks again when the panel is left with another choice, and not without one", async () => {
  await wake([idea("Harbour Lights", "idea"), idea("Paper Lanterns", "idea"), idea("Ember", "hold")]);
  const before = said();
  const leave = () => act(async () => panel()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await unfold();
  await leave();
  expect(said()).toBe(before);
  await unfold();
  await choose("On hold");
  await leave();
  expect(said()).toBe(`${LIST_CAT_VERDICT} Ember`);
  await press("Pick it up again");
  expect(mutate).toHaveBeenCalledWith({ id: "Ember", content: expect.objectContaining({ stage: "doing" }) });
});

it("opens a pick that someone is already doing", async () => {
  await wake([idea("Harbour Lights", "idea"), idea("Paper Lanterns", "idea")]);
  await wake([idea("Harbour Lights", "doing"), idea("Paper Lanterns", "doing")]);
  expect(button("Put it in Up next")).toBeUndefined();
  await press("Open it");
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(said()).toContain(onOpen.mock.calls[0]?.[0]);
  expect(mutate).not.toHaveBeenCalled();
});
