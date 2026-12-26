/** @jest-environment jsdom */

import React, { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DEFAULT_LIST_SECTIONS, listContentFromTitle, type ListIdea, type ListStage } from "@workspace/calendar-core";
import { nativeLightTheme } from "@workspace/design-tokens";
import { ListsSearchPage } from "./ListsSearchPage";

const mockTheme = nativeLightTheme;
const mockSections = DEFAULT_LIST_SECTIONS;
const mockPush = jest.fn();
let mockIdeas: ListIdea[] = [];

jest.mock("react-native", () => ({
  StyleSheet: { create: (rules: object) => rules },
  Keyboard: { dismiss: jest.fn() },
  View: () => null,
  Image: () => null,
}));
jest.mock("@expo/vector-icons", () => ({ Feather: () => null }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({ useTheme: () => ({ theme: mockTheme }) }));
jest.mock("@workspace/native-core/components/sheet/SheetPageStack", () => ({
  SheetSubPage: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  useSheetPageNavigator: () => ({ push: mockPush }),
}));
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => {
  const Slot = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    SheetScroll: Slot,
    SheetGroup: Slot,
    SheetSection: ({ children, footer }: { children?: ReactNode; footer?: string }) => (
      <div>
        {children}
        <p>{footer}</p>
      </div>
    ),
    SheetSearchField: ({ value, onChangeText }: { value: string; onChangeText: (text: string) => void }) => (
      <input value={value} onChange={(event) => onChangeText(event.target.value)} />
    ),
    SheetItem: ({ label, detail, onPress }: { label: string; detail: string; onPress: () => void }) => (
      <button onClick={onPress}>{`${label} (${detail})`}</button>
    ),
  };
});
jest.mock("@/hooks/use-lists", () => ({
  useNativeListIdeas: () => ({ ideas: { data: mockIdeas } }),
  useNativeListSections: () => ({ sections: mockSections }),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const idea = (id: string, title: string, kind: string, stage: ListStage): ListIdea => ({
  id,
  shareId: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  content: { ...listContentFromTitle(title, kind), stage },
});

function Page() {
  const [text, setText] = useState("");
  return <ListsSearchPage text={text} onChangeText={setText} />;
}

const container = document.createElement("div");
let root: Root;
const rows = () => [...container.querySelectorAll("button")].map((row) => row.textContent);
const type = (value: string) =>
  act(() => {
    const input = container.querySelector("input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(() => {
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));

it("finds saved ideas in every section and stage and opens the one tapped", () => {
  mockIdeas = [
    idea("a", "Harbour dinner", "date", "done"),
    idea("b", "Night Train", "watch", "next"),
    idea("c", "Harbour Lights", "watch", "idea"),
  ];
  act(() => root.render(<Page />));
  expect(rows()).toEqual([]);
  type("harbour");
  expect(rows()).toEqual(["Harbour Lights (Watch · Ideas)", "Harbour dinner (Dates · Done)"]);
  act(() => container.querySelector("button")?.click());
  expect(mockPush).toHaveBeenCalledWith("list-idea:c");
  type("lighthouse");
  expect(rows()).toEqual([]);
  expect(container.textContent).toContain("Nothing in your lists matches “lighthouse”.");
});

it("says how many more match than it shows", () => {
  mockIdeas = Array.from({ length: 45 }, (_, index) => idea(String(index), `Example ${index}`, "watch", "idea"));
  act(() => root.render(<Page />));
  type("example");
  expect(rows()).toHaveLength(40);
  expect(container.textContent).toContain("Showing 40 of 45.");
});
