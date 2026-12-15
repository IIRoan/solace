/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { withRepeat, withTiming } from "react-native-reanimated";
import { WorkspaceLoadingScreen } from "./WorkspaceLoadingScreen";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let mockReduceMotion = false;

jest.mock("react-native", () => ({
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

jest.mock("react-native-reanimated", () => {
  const createAnimatedComponent = <P extends object>(
    Component: React.ComponentType<P>,
  ) => {
    function AnimatedWrapper(
      props: P & { animatedProps?: Record<string, unknown> },
    ) {
      const { animatedProps, ...rest } = props;
      return <Component {...(rest as P)} {...(animatedProps ?? {})} />;
    }
    return AnimatedWrapper;
  };

  return {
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
      createAnimatedComponent,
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
      if (inMin === undefined || inMax === undefined || outMin === undefined || outMax === undefined) {
        return 0;
      }
      const ratio = inMax === inMin ? 0 : (value - inMin) / (inMax - inMin);
      return outMin + ratio * (outMax - outMin);
    },
    useAnimatedProps: (fn: () => Record<string, unknown>) => fn(),
    useAnimatedStyle: (fn: () => Record<string, unknown>) => fn(),
    useDerivedValue: (fn: () => unknown) => ({ value: fn() }),
    useSharedValue: (initial: number) => ({ value: initial }),
    withRepeat: jest.fn((value: number) => value),
    withSequence: (...values: number[]) => values[values.length - 1] ?? 0,
    withTiming: jest.fn((toValue: number) => toValue),
  };
});

jest.mock("react-native-svg", () => ({
  __esModule: true,
  default: ({
    children,
    testID,
  }: {
    children?: ReactNode;
    testID?: string;
  }) => <svg data-testid={testID}>{children}</svg>,
  ClipPath: ({ children, id }: { children?: ReactNode; id?: string }) => (
    <clipPath id={id}>{children}</clipPath>
  ),
  Defs: ({ children }: { children?: ReactNode }) => <defs>{children}</defs>,
  G: ({ children, clipPath }: { children?: ReactNode; clipPath?: string }) => (
    <g clipPath={clipPath}>{children}</g>
  ),
  Image: ({
    href,
    x,
    y,
    opacity,
  }: {
    href?: unknown;
    x?: number;
    y?: number;
    opacity?: number;
  }) => <image href={String(href)} x={x} y={y} opacity={opacity} />,
  LinearGradient: ({ children, id }: { children?: ReactNode; id?: string }) => (
    <linearGradient id={id}>{children}</linearGradient>
  ),
  Rect: ({
    x,
    y,
    width,
    fill,
  }: {
    x?: number;
    y?: number;
    width?: number;
    fill?: string;
  }) => <rect x={x} y={y} width={width} fill={fill} />,
  Stop: ({ offset }: { offset?: string }) => <stop offset={offset} />,
  Text: ({ children }: { children?: ReactNode }) => <text>{children}</text>,
}));

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

jest.mock("../providers/ThemeProvider", () => {
  const { nativeDarkTheme } = jest.requireActual<
    typeof import("@workspace/design-tokens")
  >("@workspace/design-tokens");
  return { useTheme: () => ({ theme: nativeDarkTheme }) };
});

jest.mock("../lib/use-reduce-motion", () => ({
  useReduceMotion: () => mockReduceMotion,
}));

jest.mock("../hooks/use-painted-value", () => ({
  usePaintedValue: (value: boolean) => value,
}));

jest.mock("../assets/logo.png", () => "logo.png", { virtual: true });
jest.mock("../assets/loading-starlight.jpg", () => "loading-starlight.jpg", {
  virtual: true,
});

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

  it("renders the Starlight Sweep date window and status message", () => {
    act(() => {
      root.render(
        <WorkspaceLoadingScreen
          active={true}
          message="Booting up your schedule…"
        />,
      );
    });

    const screen = container.querySelector("[data-testid='workspace-loading-screen']");
    expect(screen).not.toBeNull();
    const starlightSvg = container.querySelector("[data-testid='starlight-window-svg']");
    expect(starlightSvg).not.toBeNull();
    const skyImage = starlightSvg?.querySelector("image");
    expect(skyImage?.getAttribute("href")).toBe("loading-starlight.jpg");
    expect(Number(skyImage?.getAttribute("opacity"))).toBeLessThanOrEqual(0.5);
    expect(container.textContent).toContain("14");
    expect(container.textContent).toContain("December");
    expect(container.textContent).toContain("2026");
    expect(container.textContent).toContain("Booting up your schedule");
  });

  it("separates the long reversing background from the short progress sweep", () => {
    act(() => root.render(<WorkspaceLoadingScreen active message="Loading workspace" />));
    expect(withTiming).toHaveBeenCalledWith(1, expect.objectContaining({ duration: 30_000 }));
    expect(withTiming).toHaveBeenCalledWith(1, expect.objectContaining({ duration: 60_000 }));
    expect(withTiming).toHaveBeenCalledWith(1, expect.objectContaining({ duration: 2800 }));
    expect(withRepeat).toHaveBeenCalledWith(1, -1, true);
  });

  it("centers the starlight curtain statically when reduced motion is enabled", () => {
    mockReduceMotion = true;

    act(() => {
      root.render(
        <WorkspaceLoadingScreen active={true} message="Loading workspace" />,
      );
    });

    const curtain = container.querySelector("rect[fill^='url(#']");
    expect(curtain).not.toBeNull();
    expect(Number(curtain?.getAttribute("x"))).toBeLessThan(0);
    expect(withRepeat).not.toHaveBeenCalled();
  });
});
