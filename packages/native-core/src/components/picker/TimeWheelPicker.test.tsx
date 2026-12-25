/** @jest-environment jsdom */

import React, { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TimeWheelPicker } from "./TimeWheelPicker";

type ScrollEvent = { contentOffset: { y: number }; velocity?: { y: number } };
type ScrollHandlers = Record<"onScroll" | "onBeginDrag" | "onEndDrag" | "onMomentumEnd", (event: ScrollEvent) => void>;
type ListProps = { data: number[]; contentOffset: { y: number }; onScroll: ScrollHandlers };
const mockLists: ListProps[] = [];

jest.mock("react-native", () => ({
  FlatList: () => null,
  Pressable: () => null,
  StyleSheet: { create: (styles: object) => styles },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
jest.mock("react-native-reanimated", () => {
  const { useRef } = jest.requireActual<typeof import("react")>("react");
  return {
    __esModule: true,
    default: {
      FlatList: (props: ListProps) => {
        mockLists.push(props);
        return null;
      },
      Text: () => null,
    },
    useAnimatedScrollHandler: (handlers: ScrollHandlers) => handlers,
    useAnimatedStyle: () => ({}),
    useSharedValue: (initial: number) => useRef({ value: initial }).current,
  };
});
jest.mock("expo-haptics", () => ({ selectionAsync: async () => undefined }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({ theme: { spacing: {}, borderRadius: {}, colors: {}, typography: { fontSize: { lg: {} }, fontWeight: {} } } }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROW = 34;
let root: Root;
let picked: string[];

function Form({ open }: { open: boolean }) {
  const [time, setTime] = useState(new Date(2000, 0, 1, 12, 0));
  const change = (next: Date) => {
    picked.push(`${next.getHours()}:${String(next.getMinutes()).padStart(2, "0")}`);
    setTime(next);
  };
  return open ? <TimeWheelPicker value={time} onChange={change} timeFormat="24h" accessibilityLabel="Time" /> : null;
}

beforeEach(() => {
  mockLists.length = 0;
  picked = [];
  root = createRoot(document.createElement("div"));
  act(() => root.render(<Form open />));
});
afterEach(() => act(() => root.unmount()));

const wheel = (name: "hour" | "minute") => mockLists.at(name === "hour" ? -2 : -1)!;
const close = () => act(() => root.render(<Form open={false} />));

function flick(name: "hour" | "minute", rows: number) {
  const list = wheel(name);
  const event = { contentOffset: { y: list.contentOffset.y + rows * ROW }, velocity: { y: 2 } };
  act(() => {
    list.onScroll.onBeginDrag(event);
    list.onScroll.onEndDrag(event);
    list.onScroll.onScroll(event);
  });
  return event;
}

it("keeps the row a wheel shows when the picker closes while it still turns", () => {
  flick("hour", 3);
  expect(picked).toEqual([]);
  close();
  expect(picked).toEqual(["15:00"]);
});

it("keeps both wheels when both still turn", () => {
  flick("hour", 3);
  flick("minute", 20);
  close();
  expect(picked.at(-1)).toBe("15:20");
});

it("reports a wheel once when it stopped before the picker closed", () => {
  const event = flick("hour", -2);
  act(() => wheel("hour").onScroll.onMomentumEnd(event));
  close();
  expect(picked).toEqual(["10:00"]);
});

it("reports nothing when no wheel was turned", () => {
  close();
  expect(picked).toEqual([]);
});
