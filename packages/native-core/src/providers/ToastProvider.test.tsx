/** @jest-environment jsdom */

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ToastOptions } from "@workspace/native-core/lib/toast-queue";
import { ToastProvider, useToast } from "./ToastProvider";

const mockSwipes: ((event: { translationY: number; velocityY: number }) => void)[] = [];
const mockActiveOffsetY = jest.fn();

jest.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibilityWithOptions: jest.fn() },
  Platform: { OS: "ios", select: () => ({}) },
  Pressable: ({ accessibilityLabel, onPress }: { accessibilityLabel: string; onPress: () => void }) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress} />
  ),
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
  Text: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));
jest.mock("react-native-gesture-handler", () => {
  const gesture = (onEnd: (handler: never) => void) => {
    const chain = { activeOffsetY: (offset: unknown) => { mockActiveOffsetY(offset); return chain; }, enabled: () => chain, onUpdate: () => chain, onEnd: (handler: never) => { onEnd(handler); return chain; } };
    return chain;
  };
  return {
    Gesture: { Pan: () => gesture((handler) => mockSwipes.push(handler)), Tap: () => gesture(() => undefined), Race: () => ({}) },
    GestureDetector: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  };
});
jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: { View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div> },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: unknown) => ({ value }),
  withSpring: (value: unknown) => value,
  withTiming: (value: unknown, _config: unknown, done?: (finished: boolean) => void) => { done?.(true); return value; },
}));
jest.mock("react-native-worklets", () => ({ scheduleOnRN: (run: (...args: unknown[]) => void, ...args: unknown[]) => run(...args) }));
jest.mock("expo-haptics", () => ({ notificationAsync: async () => undefined, impactAsync: async () => undefined, NotificationFeedbackType: {}, ImpactFeedbackStyle: {} }));
jest.mock("@expo/vector-icons", () => ({ Feather: () => null }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
jest.mock("./ThemeProvider", () => ({ useTheme: () => ({ theme: jest.requireActual<typeof import("@workspace/design-tokens")>("@workspace/design-tokens").nativeMailLightTheme }) }));

describe("closing a toast that holds unsaved work", () => {
  let root: Root;
  let container: HTMLDivElement;
  let toast: ReturnType<typeof useToast>["toast"];
  const onDismiss = jest.fn();
  const onPress = jest.fn();

  function Caller() {
    toast = useToast().toast;
    return null;
  }

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockSwipes.length = 0;
    container = document.createElement("div");
    root = createRoot(container);
    await act(async () => root.render(<ToastProvider><Caller /></ToastProvider>));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    jest.useRealTimers();
  });

  const show = (options: ToastOptions) =>
    act(async () => toast("Couldn't send your message.", "error", { action: { label: "Open", onPress }, onDismiss, ...options }));
  const press = (label: string) =>
    act(async () => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.click());

  it("tells the caller once when Dismiss or a swipe closes it", async () => {
    await show({ duration: null });
    await press("Dismiss");
    expect(onDismiss).toHaveBeenCalledTimes(1);
    await show({ duration: null });
    await act(async () => mockSwipes.at(-1)?.({ translationY: 30, velocityY: 0 }));
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });

  it("takes over only once a finger moves down, so a tap that slips still reaches the buttons", async () => {
    await show({ duration: null });
    const [offset] = mockActiveOffsetY.mock.lastCall as [number | [number, number]];
    const [up, down] = Array.isArray(offset) ? offset : [-Infinity, offset];
    const takesOver = (moved: number) => moved < up || moved > down;
    expect([-40, -3, 0, 3, 40].map(takesOver)).toEqual([false, false, false, false, true]);
  });

  it("shows two at a time and the next one once those are closed", async () => {
    for (let count = 0; count < 4; count += 1) await show({ duration: null });
    expect(container.querySelectorAll('[aria-label="Dismiss"]')).toHaveLength(2);
    expect(container.textContent).toContain("2 more");
    await press("Dismiss");
    await press("Dismiss");
    await press("Dismiss");
    expect(container.querySelectorAll('[aria-label="Dismiss"]')).toHaveLength(1);
    expect(container.textContent).not.toContain("more");
    expect(onDismiss).toHaveBeenCalledTimes(3);
  });

  it("says nothing when its action was used or its time is up", async () => {
    await show({ duration: null });
    await press("Open");
    expect(onPress).toHaveBeenCalledTimes(1);
    await show({ duration: 5000 });
    await act(async () => jest.advanceTimersByTime(10_000));
    expect(container.textContent).not.toContain("Couldn't send");
    expect(onDismiss).not.toHaveBeenCalled();
  });
});
