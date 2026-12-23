/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SheetPageStack, SheetSubPage, useSheetPageStack } from "./SheetPageStack";

let mockLocked = false;
const mockSwipeEnabled = jest.fn<void, [boolean]>();

jest.mock("react-native", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    BackHandler: { addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
    StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
    Text: Pass,
    View: Pass,
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  };
});
jest.mock("react-native-gesture-handler", () => {
  const pan: Record<string, (value: never) => unknown> = {};
  for (const name of ["activeOffsetX", "failOffsetX", "failOffsetY", "onStart", "onUpdate", "onEnd"]) {
    pan[name] = () => pan;
  }
  pan.enabled = (value) => {
    mockSwipeEnabled(value);
    return pan;
  };
  return {
    Gesture: { Pan: () => pan },
    GestureDetector: ({ children }: { children: ReactNode }) => children,
  };
});
jest.mock("react-native-reanimated", () => {
  const { useRef } = jest.requireActual<typeof import("react")>("react");
  return {
    __esModule: true,
    default: { View: ({ children }: { children?: ReactNode }) => <div>{children}</div> },
    Easing: { out: () => () => 0, cubic: () => 0 },
    cancelAnimation: jest.fn(),
    clamp: (value: number) => value,
    useAnimatedStyle: () => ({}),
    useSharedValue: (initial: number) => useRef({ value: initial }).current,
    withTiming: (target: number) => target,
  };
});
jest.mock("react-native-worklets", () => ({ scheduleOnRN: jest.fn() }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({
    theme: jest.requireActual<typeof import("@workspace/design-tokens")>("@workspace/design-tokens").lightTheme,
  }),
}));
jest.mock("@workspace/native-core/components/BottomSheet", () => ({
  SheetScrollFocusProvider: ({ children }: { children: ReactNode }) => children,
  useIsSheetLocked: () => mockLocked,
}));
jest.mock("@workspace/native-core/components/layout/HeaderIconButton", () => ({
  HeaderIconButton: ({ disabled, accessibilityLabel }: { disabled?: boolean; accessibilityLabel: string }) => (
    <button aria-label={accessibilityLabel} disabled={disabled} />
  ),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let container: HTMLDivElement;

function Settings() {
  const state = useSheetPageStack("root", true);
  return (
    <>
      <button name="open" onClick={() => state.push("recovery-kit")} />
      <SheetPageStack
        state={state}
        renderPage={(page) => <SheetSubPage title={page} backLabel={page === "root" ? undefined : "Back"}>{null}</SheetSubPage>}
      />
    </>
  );
}

beforeEach(() => {
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => act(() => root.unmount()));

it.each([false, true])("lets a page be left by its button and by swiping only while unlocked (locked: %s)", (locked) => {
  mockLocked = locked;
  act(() => root.render(<Settings />));
  act(() => container.querySelector<HTMLButtonElement>("[name=open]")?.click());

  expect(container.querySelector<HTMLButtonElement>("[aria-label=Back]")?.disabled).toBe(locked);
  expect(mockSwipeEnabled).toHaveBeenLastCalledWith(!locked);
});
