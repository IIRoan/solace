/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { DEFAULT_LIST_SECTIONS, listContentFromTitle, type ListIdea, type ListItemContent } from "@workspace/calendar-core";
import { ListEpisodeButtons } from "./ListEpisodeButtons";
import { ListIdeaTile } from "./ListIdeaTile";

type Press = { children: ReactNode; onPress: () => void; disabled?: boolean; accessibilityLabel: string };

jest.mock("react-native", () => ({
  StyleSheet: { create: (rules: object) => rules, hairlineWidth: 1 },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  Pressable: ({ children, onPress, disabled, accessibilityLabel }: Press) => (
    <button aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}>{children}</button>
  ),
}));
jest.mock("@expo/vector-icons", () => ({ Feather: () => null }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({ theme: jest.requireActual("@workspace/design-tokens").nativeLightTheme }),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const content: ListItemContent = { ...listContentFromTitle("Harbour Lights", "watch"), stage: "doing", progress: { current: 1, total: 4 } };

it("opens the whole tile without exposing episode controls on the board", () => {
  const view = document.createElement("div");
  const root = createRoot(view);
  const open = jest.fn();
  const idea: ListIdea = { id: "a".repeat(32), shareId: null, createdAt: new Date(0), updatedAt: new Date(1), content };
  try {
    act(() => root.render(<ListIdeaTile idea={idea} sections={DEFAULT_LIST_SECTIONS} onPress={open} />));
    expect(view.querySelectorAll("button")).toHaveLength(1);
    expect(view.querySelector("button")?.getAttribute("aria-label")).toContain("1 of 4 episodes watched");
    expect(view.textContent).toContain("1/4");
    view.querySelector("button")?.click();
    expect(open).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
  }
});

it("allows adding and removing episodes within the show's bounds", () => {
  const view = document.createElement("div");
  const root = createRoot(view);
  const step = jest.fn();
  const render = (current: number) => {
    const show = { ...content, progress: { current, total: 1 } };
    act(() => root.render(<ListEpisodeButtons content={show} onStep={step} />));
  };
  const button = (direction: string) => view.querySelector<HTMLButtonElement>(`[aria-label="One ${direction} episode of Harbour Lights"]`);
  try {
    render(0);
    expect(button("less")?.disabled).toBe(true);
    button("more")?.click();
    render(1);
    expect(button("more")?.disabled).toBe(true);
    button("less")?.click();
    expect(step.mock.calls).toEqual([[1], [-1]]);
  } finally {
    act(() => root.unmount());
  }
});
