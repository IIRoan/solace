/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ListsCard } from "../components/lists/ListsPage";
import { useListsPage } from "./use-lists-page";

jest.mock("./use-lists", () => ({ useNativeListsEnabled: () => true }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mockRenderBoard = jest.fn();
jest.mock("../components/lists/ListsBoardPage", () => ({
  ListsBoardPage: (props: object) => {
    mockRenderBoard(props);
    return null;
  },
}));
jest.mock("../components/calendar/CalendarTopToolbar", () => ({}));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({ theme: { colors: { card: "#fff" } } }),
}));
jest.mock("react-native", () => ({
  StyleSheet: { create: (styles: object) => styles },
  View: ({ children, onLayout }: { children: ReactNode; onLayout: (event: object) => void }) => (
    <div>
      <button onClick={() => onLayout({ nativeEvent: { layout: { width: 390 } } })}>Layout</button>
      {children}
    </div>
  ),
}));
jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: { View: ({ children }: { children: ReactNode }) => <div>{children}</div> },
  Easing: { out: jest.fn() },
  useSharedValue: () => ({ set: jest.fn() }),
  useAnimatedStyle: () => ({}),
  withTiming: jest.fn(),
}));

function Screen() {
  const lists = useListsPage();
  return (
    <ListsCard lists={lists} style={{}}>
      <button id="add" onClick={() => lists.setText("Watch")}>Add</button>
    </ListsCard>
  );
}

it("keeps offscreen board props stable until the add text changes", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() => root.render(<Screen />));
    act(() => container.querySelector("button")?.click());
    act(() => root.render(<Screen />));
    expect(mockRenderBoard).toHaveBeenCalledTimes(1);
    act(() => container.querySelector<HTMLButtonElement>("#add")?.click());
    expect(mockRenderBoard).toHaveBeenCalledTimes(2);
    expect(mockRenderBoard).toHaveBeenLastCalledWith(expect.objectContaining({ text: "Watch" }));
  } finally {
    act(() => root.unmount());
  }
});
