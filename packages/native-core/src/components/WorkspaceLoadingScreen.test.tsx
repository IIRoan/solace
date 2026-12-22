/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { withRepeat, withTiming } from "react-native-reanimated";
import { WorkspaceLoadingScreen } from "./WorkspaceLoadingScreen";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let mockReduceMotion = false;

const mockAnnounce = jest.fn();
jest.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: (text: string) => mockAnnounce(text) },
  Platform: { OS: "ios" },
  StyleSheet: {
    absoluteFill: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
    create: <T,>(styles: T) => styles,
  },
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Image: ({ source }: { source?: unknown }) => (
    <img alt="" data-source={String(source)} />
  ),
  useWindowDimensions: () => ({ width: 390, height: 844 }),
}));

jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: {
    View: ({
      children,
      testID,
    }: {
      children?: ReactNode;
      testID?: string;
    }) => <div data-testid={testID}>{children}</div>,
    Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    Image: ({ source }: { source?: unknown }) => (
      <img alt="" data-source={String(source)} />
    ),
  },
  Easing: {
    linear: (x: number) => x,
    sin: (x: number) => x,
    quad: (x: number) => x,
    cubic: (x: number) => x,
    inOut: (fn: (x: number) => number) => fn,
    out: (fn: (x: number) => number) => fn,
  },
  cancelAnimation: jest.fn(),
  interpolate: (value: number, input: number[], output: number[]) => {
    const [inMin, inMax] = input;
    const [outMin, outMax] = output;
    if (
      inMin === undefined ||
      inMax === undefined ||
      outMin === undefined ||
      outMax === undefined
    ) {
      return 0;
    }
    const ratio = inMax === inMin ? 0 : (value - inMin) / (inMax - inMin);
    return outMin + ratio * (outMax - outMin);
  },
  useAnimatedStyle: (fn: () => Record<string, unknown>) => fn(),
  useDerivedValue: (fn: () => unknown) => ({ value: fn() }),
  useSharedValue: (initial: number) => ({ value: initial }),
  withRepeat: jest.fn((value: number) => value),
  withSequence: (...values: number[]) => values[values.length - 1] ?? 0,
  withTiming: jest.fn((toValue: number) => toValue),
}));

jest.mock("@workspace/native-core/components/sheet/SheetSections", () => ({
  SheetButton: ({
    label,
    onPress,
    pending = false,
    disabled = false,
  }: {
    label: string;
    onPress: () => void;
    pending?: boolean;
    disabled?: boolean;
  }) => (
    <button aria-label={label} disabled={pending || disabled} onClick={onPress} />
  ),
}));

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

jest.mock("@workspace/native-core/providers/ThemeProvider", () => {
  const { nativeDarkTheme } = jest.requireActual<
    typeof import("@workspace/design-tokens")
  >("@workspace/design-tokens");
  return { useTheme: () => ({ theme: nativeDarkTheme }) };
});

jest.mock("@workspace/native-core/lib/use-reduce-motion", () => ({
  useReduceMotion: () => mockReduceMotion,
}));

jest.mock("@workspace/native-core/hooks/use-painted-value", () => ({
  usePaintedValue: (value: boolean) => value,
}));

jest.mock("../assets/logo.png", () => "logo.png", { virtual: true });

describe("WorkspaceLoadingScreen", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-14T12:00:00.000Z"));
    mockReduceMotion = false;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  it("starts the date timer only when visible and refreshes the date on reveal", () => {
    const interval = jest.spyOn(globalThis, "setInterval");
    try {
      act(() => root.render(<WorkspaceLoadingScreen active={false} message="Loading" />));
      expect(interval).not.toHaveBeenCalled();
      jest.setSystemTime(new Date("2026-12-15T12:00:00.000Z"));
      act(() => root.render(<WorkspaceLoadingScreen active message="Loading" />));
      expect(interval).toHaveBeenCalledWith(expect.any(Function), 60_000);
      expect(container.textContent).toContain("15");
    } finally {
      interval.mockRestore();
    }
  });

  it("renders the Split Ink date board and status message", () => {
    act(() => {
      root.render(
        <WorkspaceLoadingScreen
          active={true}
          message="Booting up your schedule…"
        />,
      );
    });

    const screen = container.querySelector(
      "[data-testid='workspace-loading-screen']",
    );
    expect(screen).not.toBeNull();
    expect(
      container.querySelector("[data-testid='split-ink-highlight']"),
    ).not.toBeNull();
    expect(container.textContent).toContain("14");
    expect(container.textContent).toContain("December");
    expect(container.textContent).toContain("2026");
    expect(container.textContent).toContain("Booting up your schedule");
  });

  it("offers Try now and Sign out only once startup has failed", () => {
    const onRetry = jest.fn();
    const onSignOut = jest.fn();
    const button = (label: string) =>
      container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
    act(() => root.render(<WorkspaceLoadingScreen active message="Loading" />));
    expect(button("Try now")).toBeNull();

    const show = (retrying: boolean, signingOut = false, canRetry = true) =>
      act(() =>
        root.render(
          <WorkspaceLoadingScreen
            active
            message="Waiting to reconnect…"
            recovery={{ canRetry, retrying, signingOut, onRetry, onSignOut }}
          />,
        ),
      );
    show(false);
    act(() => button("Try now")?.click());
    act(() => button("Sign out")?.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onSignOut).toHaveBeenCalledTimes(1);

    show(true);
    expect(button("Try now")?.disabled).toBe(true);
    expect(button("Sign out")?.disabled).toBe(false);
    show(false, true);
    expect(button("Try now")?.disabled).toBe(true);
    expect(button("Sign out")?.disabled).toBe(true);
    show(true, false, false);
    expect(button("Try now")).toBeNull();
    expect(button("Sign out")?.disabled).toBe(false);
    expect(mockAnnounce.mock.calls).toEqual([["Loading"], ["Waiting to reconnect…"]]);
  });

  it("runs the synchronized 3200ms split-ink sweep and logo pulse", () => {
    act(() =>
      root.render(<WorkspaceLoadingScreen active message="Loading workspace" />),
    );
    expect(withTiming).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ duration: 3200 }),
    );
    expect(withRepeat).toHaveBeenCalledTimes(2);
  });

  it("keeps animations still when reduced motion is enabled", () => {
    mockReduceMotion = true;

    act(() => {
      root.render(
        <WorkspaceLoadingScreen active={true} message="Loading workspace" />,
      );
    });

    expect(withRepeat).not.toHaveBeenCalled();
  });
});
