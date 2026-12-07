/** @jest-environment jsdom */

import React, { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import { DEFAULT_LIST_SECTIONS, type ListSection } from "@workspace/calendar-core";

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));

import { ListSectionsSettings } from "../../components/lists/list-sections-settings";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const saved: ListSection[][] = [];

function Harness() {
  const [sections, setSections] = useState<ListSection[]>([...DEFAULT_LIST_SECTIONS]);
  return (
    <ListSectionsSettings
      sections={sections}
      counts={{}}
      shared={false}
      save={(change) => {
        const next = change(sections);
        saved.push(next);
        setSections(next);
      }}
    />
  );
}

const latest = () => saved.at(-1) ?? [...DEFAULT_LIST_SECTIONS];

function type(input: HTMLInputElement, value: string, enter = true) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  if (enter) act(() => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
}

const button = (text: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (item) => item.textContent === text || item.getAttribute("aria-label") === text,
  );
const input = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
const watch = () => latest().find((section) => section.id === "watch");

describe("ListSectionsSettings", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    saved.length = 0;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<Harness />));
  });

  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = "";
  });

  it("gives a section another icon and any colour typed as hex, refusing a short one", () => {
    act(() => button("Watch")?.click());
    act(() => button("Film")?.click());
    expect(watch()?.icon).toBe("film");

    const hex = input("Custom color, as hex");
    if (!hex) throw new Error("hex field missing");
    type(hex, "5e8c6");
    expect(document.body.textContent).toContain("Use 6 hex digits");
    expect(watch()?.color).toBe("blue");

    type(hex, "5e8c6a");
    expect(document.body.textContent).not.toContain("Use 6 hex digits");
    expect(watch()?.color).toBe("#5E8C6A");
    expect(document.querySelector('[role="radio"][aria-label="Blue"]')?.getAttribute("aria-checked")).toBe("false");
  });

  it("adds a section of the user's own with the name typed and the icon picked", () => {
    act(() => button("Add")?.click());
    expect(button("Add section")?.disabled).toBe(true);
    act(() => button("Mountain")?.click());
    const name = input("Section name");
    if (!name) throw new Error("name field missing");
    type(name, "Hikes");
    const hikes = latest().find((section) => section.label === "Hikes");
    expect(hikes?.icon).toBe("mountain");
    expect(hikes?.id).toMatch(/^[0-9a-f]{32}$/);
  });
});
