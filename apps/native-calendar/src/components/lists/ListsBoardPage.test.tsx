/** @jest-environment jsdom */

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { DEFAULT_LIST_SECTIONS, listContentFromTitle, type ListIdea, type ListStage } from "@workspace/calendar-core";
import { nativeLightTheme as mockTheme } from "@workspace/design-tokens";
import { ListsBoardPage } from "./ListsBoardPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let mockIdeas: ListIdea[] = [];
const mockSections = DEFAULT_LIST_SECTIONS;
let mockSaved: () => void = () => undefined;
const mockMutateAsync = () => new Promise<void>((resolve) => (mockSaved = resolve));
let mockBoard: { shown: ListIdea[]; moveTo: (idea: ListIdea, stage: ListStage, index: number) => void };

jest.mock("react-native", () => ({
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
  View: () => null,
}));
jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: { FlatList: () => null },
  useAnimatedScrollHandler: () => undefined,
  useSharedValue: () => ({ set: () => undefined }),
}));
jest.mock("react-native-worklets", () => ({}));
jest.mock("@expo/vector-icons", () => ({}));
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => ({}));
jest.mock("@workspace/native-core/hooks/use-fade-in-after-paint", () => ({}));
jest.mock("@workspace/native-core/hooks/use-keyboard", () => ({}));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({ useTheme: () => ({ theme: mockTheme }) }));
jest.mock("@/hooks/use-lists", () => ({
  useNativeListIdeas: () => ({ ideas: { data: mockIdeas }, update: { mutateAsync: mockMutateAsync } }),
  useNativeListPicturesRefresh: () => undefined,
  useNativeListDateEvents: () => undefined,
  useNativeAddListIdea: () => ({}),
  useNativeListSections: () => ({ sections: mockSections }),
  useNativeListsPreferences: () => ({ preferences: {} }),
}));
jest.mock("./BoardGameGeekCredit", () => ({}));
jest.mock("./ListControls", () => ({ ListKindChips: () => null, ListStageSwitch: () => null }));
jest.mock("./ListsDrag", () => ({
  ListDragLayer: () => null,
  useListDrag: (shown: ListIdea[], moveTo: typeof mockBoard.moveTo) => {
    mockBoard = { shown, moveTo };
    return {};
  },
}));

const idea = (id: string, order: number): ListIdea => ({
  id,
  shareId: null,
  content: { ...listContentFromTitle(id, "watch"), order },
  createdAt: new Date(0),
  updatedAt: new Date(0),
});

it("follows a reorder from another device once its own drop is saved", async () => {
  const root = createRoot(document.createElement("div"));
  const show = (...ideas: ListIdea[]) => {
    mockIdeas = ideas;
    act(() => root.render(<ListsBoardPage text="" onAdded={() => undefined} onOpenIdea={() => undefined} section={null} onSectionChange={() => undefined} />));
    return mockBoard.shown.map(({ id }) => id);
  };
  const dragged = idea("c", 3);
  expect(show(idea("a", 1), idea("b", 2), dragged)).toEqual(["a", "b", "c"]);
  act(() => mockBoard.moveTo(dragged, "idea", 0));
  expect(mockBoard.shown.map(({ id }) => id)).toEqual(["c", "a", "b"]);
  await act(async () => mockSaved());
  expect(show(idea("a", 1), idea("b", 2), idea("c", 9))).toEqual(["a", "b", "c"]);
  act(() => root.unmount());
});
