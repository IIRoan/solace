/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import { DEFAULT_LIST_SECTIONS, type ListIdea, type ListItemContent } from "@workspace/calendar-core";

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
const mockPlanMutate = jest.fn();
const mockPlan = { shared: false };
const mockNara = { name: "Nara Park", address: "Nara, Japan", locality: "Nara", category: "Park", distanceKm: 3.2, latitude: 34.685, longitude: 135.843 };
jest.mock("@/hooks/use-lists", () => ({
  deleteListIdea: jest.fn(),
  useListPlaceMap: () => ({ image: null, failed: false }),
  useListPlaceSearch: (text: string) => ({ results: text.startsWith("Nara") ? [mockNara] : [], near: "Tokyo", searching: false, message: null }),
  useListPlan: () => ({ plan: { mutate: mockPlanMutate }, shared: mockPlan.shared, timezone: "Europe/Amsterdam", timeFormat: "24h", weekStartsOn: 1 }),
  useListWhereToWatch: () => ({ isPending: false, isSuccess: true, isError: false, data: [] }),
  useListsPreferences: () => ({ preferences: {} }),
}));
jest.mock("@/components/lists/list-tile", () => ({ ListPicture: () => null, UnavailableIdea: () => null }));

import { ListDetail } from "@/components/lists/list-detail";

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
const button = (text: string) => {
  const items = Array.from(document.querySelectorAll<HTMLElement>("button, [role=menuitem]"));
  return items.find((item) => item.textContent === text) ?? items.find((item) => item.textContent?.startsWith(text));
};

function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const key = (target: Element | null | undefined, init: KeyboardEventInit) =>
  act(() => void target?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init })));

function openPlaceSearch(trigger: HTMLElement | null | undefined, label: string) {
  act(() => trigger?.click());
  const field = byLabel<HTMLInputElement>(label);
  if (!field) throw new Error("no place search");
  return field;
}

describe("ListDetail", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (value: ListIdea) => act(() => root.render(<ListDetail idea={value} lists={lists} sections={DEFAULT_LIST_SECTIONS} onClose={() => {}} onOpenSettings={() => {}} />));

  beforeEach(() => {
    // jsdom has no matchMedia, which the date and time pickers ask.
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: (media: string) => ({ matches: false, media, addEventListener: jest.fn(), removeEventListener: jest.fn() }),
    });
    // jsdom drops focus before a blur fires, where a browser's page keeps it unless the window itself is left.
    jest.spyOn(document, "hasFocus").mockReturnValue(true);
    // jsdom does not scroll, so the search keeping its highlighted place in view has nothing to call.
    Element.prototype.scrollIntoView = () => {};
    mutate.mockClear();
    mockPlanMutate.mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows a note written elsewhere and never saves the old one back over it", () => {
    render(idea({ note: "Bring cash" }));
    const note = () => container.querySelector<HTMLTextAreaElement>("textarea[aria-label=Note]");
    render(idea({ note: "Bring cash and an umbrella" }));
    expect(note()?.value).toBe("Bring cash and an umbrella");
    act(() => note()?.focus());
    act(() => note()?.blur());
    expect(mutate).not.toHaveBeenCalled();
  });

  it("keeps a note being typed when another one arrives, and saves it on leaving", () => {
    render(idea({ note: "Bring cash" }));
    const note = container.querySelector<HTMLTextAreaElement>("textarea[aria-label=Note]");
    if (!note) throw new Error("no note field");
    act(() => note.focus());
    type(note, "Book the ferry");
    render(idea({ note: "Bring an umbrella" }));
    expect(note.value).toBe("Book the ferry");
    act(() => note.blur());
    expect(saved()?.note).toBe("Book the ferry");
    render(idea({ note: "Book the ferry" }));
    render(idea({ note: "Ferry booked" }));
    expect(note.value).toBe("Ferry booked");
  });

  it("adds a block from Add and saves a place typed into its search", () => {
    render(idea({}));
    expect(button("Add a place")).toBeUndefined();
    key(button("Add"), { key: "Enter" });
    act(() => button("Places")?.click());
    const field = openPlaceSearch(button("Add a place"), "Add a place");
    expect(field.value).toBe("");
    type(field, "Fushimi Inari Taisha, Kyoto");
    key(field, { key: "Enter" });
    expect(saved()?.places).toEqual([{ name: "Fushimi Inari Taisha", area: "Kyoto" }]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("adds the place Apple Maps suggests once it is chosen, where Apple put it", () => {
    render(idea({ places: [] }));
    key(button("Add"), { key: "Enter" });
    act(() => button("Places")?.click());
    const field = openPlaceSearch(button("Add a place"), "Add a place");
    type(field, "Nara");
    expect(document.querySelector('[role="option"]')?.textContent).toContain("Nara Park");
    key(field, { key: "ArrowDown" });
    key(field, { key: "Enter" });
    expect(saved()?.places).toEqual([{ name: "Nara Park", area: "Nara, Japan", coordinate: { latitude: 34.685, longitude: 135.843 } }]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("shows no map until a place is pointed at, then one in a tray under the results, and uses it from there", () => {
    jest.useFakeTimers();
    try {
      render(idea({ places: [] }));
      key(button("Add"), { key: "Enter" });
      act(() => button("Places")?.click());
      const field = openPlaceSearch(button("Add a place"), "Add a place");
      type(field, "Nara");
      expect(document.querySelector('[role="option"]')?.textContent).toBe("Nara ParkNara · 3.2 km");
      act(() => jest.advanceTimersByTime(1000));
      expect(byLabel("Map of Nara Park")).toBeNull();
      key(field, { key: "ArrowDown" });
      act(() => jest.advanceTimersByTime(200));
      expect(byLabel("Map of Nara Park")).not.toBeNull();
      expect(document.body.textContent).toContain("Park · 3.2 km from Tokyo");
      act(() => byLabel("Use Nara Park")?.click());
      expect(saved()?.places).toEqual([{ name: "Nara Park", area: "Nara, Japan", coordinate: { latitude: 34.685, longitude: 135.843 } }]);
    } finally {
      jest.useRealTimers();
    }
  });

  it("shows a date's place as a card with its map that opens the search holding it, and keeps it when left as it was", () => {
    render(idea({ kind: "date", place: { name: "Nara Park", area: "Nara, Japan", coordinate: { latitude: 34.685, longitude: 135.843 } } }));
    expect(byLabel("Map of Nara Park")).not.toBeNull();
    expect(byLabel("Where")).toBeNull();
    const field = openPlaceSearch(byLabel("Change where: Nara Park, Nara, Japan"), "Where");
    expect(field.value).toBe("Nara Park, Nara, Japan");
    expect(field.closest('[role="dialog"]')).not.toBeNull();
    expect(button("Use")).toBeUndefined();
    key(field, { key: "Enter" });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(saved()).toBeUndefined();
  });

  it("changes one of an idea's places in its own spot from its card", () => {
    render(idea({ places: [{ name: "Nara Park", area: "Nara" }, { name: "Todai-ji" }] }));
    const field = openPlaceSearch(byLabel("Change place: Nara Park, Nara"), "Place");
    expect(field.value).toBe("Nara Park, Nara");
    type(field, "Kasuga Taisha, Nara");
    key(field, { key: "Enter" });
    expect(saved()?.places).toEqual([{ name: "Kasuga Taisha", area: "Nara" }, { name: "Todai-ji" }]);
    act(() => byLabel("Remove Todai-ji")?.click());
    expect(saved()?.places).toEqual([{ name: "Nara Park", area: "Nara" }]);
  });

  it("removes a date's place from its card", () => {
    render(idea({ kind: "date", place: { name: "Vondelpark" } }));
    expect(byLabel("Map of Vondelpark")).toBeNull();
    act(() => byLabel("Remove Vondelpark")?.click());
    expect(saved()).toBeDefined();
    expect(saved()?.place).toBeUndefined();
  });

  it("keeps a date's place when the text typed over it names none", () => {
    render(idea({ kind: "date", place: { name: "Vondelpark" } }));
    const field = openPlaceSearch(byLabel("Change where: Vondelpark"), "Where");
    type(field, ", Amsterdam");
    key(field, { key: "Enter" });
    expect(saved()).toBeUndefined();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("saves nothing when the search is closed with Escape", () => {
    render(idea({ kind: "date" }));
    const field = openPlaceSearch(button("Add a place"), "Where");
    type(field, "Nara");
    key(field, { key: "Escape" });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(saved()).toBeUndefined();
  });

  it("opens a place in Apple Maps or Google Maps from its Directions menu", () => {
    render(idea({ places: [{ name: "Nara Park", area: "Nara, Japan", coordinate: { latitude: 34.685, longitude: 135.843 } }] }));
    expect(button("Apple Maps")).toBeUndefined();
    key(byLabel("Directions to Nara Park"), { key: "Enter" });
    const apple = button("Apple Maps");
    const google = button("Google Maps");
    expect(apple?.getAttribute("href")).toBe("https://maps.apple.com/?q=Nara%20Park&ll=34.685,135.843");
    expect(apple?.getAttribute("target")).toBe("_blank");
    expect(google?.getAttribute("href")).toBe("https://www.google.com/maps/search/?api=1&query=Nara%20Park%2C%20Nara%2C%20Japan");
  });

  it("shows the blocks an idea already holds", () => {
    render(idea({ todos: [{ text: "Book a ryokan", done: false }], when: "Next spring" }));
    expect(byLabel("Add something to do")).not.toBeNull();
    expect(document.querySelector<HTMLInputElement>('input[aria-label="When"]')?.value).toBe("Next spring");
    expect(button("Add a place")).toBeUndefined();
  });

  it("leaves a date's day and cost to its plan", () => {
    render(idea({ kind: "date" }));
    key(button("Add"), { key: "Enter" });
    expect(button("Budget")).toBeUndefined();
    expect(button("When")).toBeUndefined();
    expect(button("Places")).toBeDefined();
  });

  it("saves a date's place from its plan and puts its day in the calendar", () => {
    render(idea({ kind: "date", title: "Picnic" }));
    const where = openPlaceSearch(button("Add a place"), "Where");
    type(where, " Vondelpark ");
    key(where, { key: "Enter" });
    expect(saved()?.place).toEqual({ name: "Vondelpark" });

    act(() => button("Add to calendar")?.click());
    expect(mockPlanMutate).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "a".repeat(32), draft: expect.objectContaining({ start: "19:00", end: "21:00" }) }),
    );

    const planned = { start: "2026-12-19T18:00:00.000Z", end: "2026-12-19T20:00:00.000Z", id: "e".repeat(32) };
    render(idea({ kind: "date", title: "Picnic", planned }));
    expect(button("Add to calendar")).toBeUndefined();
    expect(byLabel("Day: Sat, Dec 19")).not.toBeNull();
    act(() => button("Remove from calendar")?.click());
    expect(mockPlanMutate).toHaveBeenLastCalledWith(expect.objectContaining({ draft: null }));
  });

  it("says a date on a shared list goes in both calendars", () => {
    mockPlan.shared = true;
    try {
      render(idea({ kind: "date", title: "Picnic" }));
      expect(button("Add to calendar")).toBeUndefined();
      expect(button("Add to both calendars")).toBeDefined();
      expect(container.textContent).toContain("Adding it puts it in both your calendars as an event.");
    } finally {
      mockPlan.shared = false;
    }
  });

  it("calls the text of a game a description, and a trip's a note", () => {
    render(idea({ kind: "play", note: "Lay tiles." }));
    expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Description"]')?.value).toBe("Lay tiles.");
    expect(byLabel("Note")).toBeNull();
    render(idea({ kind: "date" }));
    expect(byLabel("Note")).not.toBeNull();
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
