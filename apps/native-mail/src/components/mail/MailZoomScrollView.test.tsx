/** @jest-environment jsdom */
import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MailZoomScrollView } from "./MailZoomScrollView";

let mockOS = "ios";
let mockMounts = 0;
const mockScrollTo = jest.fn();
const mockSetNativeProps = jest.fn();
const mockValues: { value: number }[] = [];

jest.mock("react-native", () => {
  const { forwardRef, useImperativeHandle } =
    jest.requireActual<typeof import("react")>("react");
  return {
    Platform: {
      get OS() {
        return mockOS;
      },
    },
    ScrollView: forwardRef(({ children }: { children?: ReactNode }, ref) => {
      useImperativeHandle(ref, () => ({
        scrollTo: mockScrollTo,
        setNativeProps: mockSetNativeProps,
      }));
      return <div>{children}</div>;
    }),
  };
});
jest.mock("react-native-reanimated", () => {
  const { useRef } = jest.requireActual<typeof import("react")>("react");
  return {
    __esModule: true,
    default: {
      View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    },
    cancelAnimation: jest.fn(),
    useAnimatedStyle: () => ({}),
    useSharedValue: (initial: number) => {
      const ref = useRef({
        value: initial,
        set(value: number) {
          this.value = value;
        },
      });
      if (!mockValues.includes(ref.current)) mockValues.push(ref.current);
      return ref.current;
    },
  };
});
jest.mock("react-native-gesture-handler", () => {
  const chain = new Proxy({}, { get: () => () => chain });
  return {
    Gesture: new Proxy({}, { get: () => () => chain }),
    GestureDetector: ({ children }: { children?: ReactNode }) => children,
  };
});
jest.mock("react-native-worklets", () => ({ scheduleOnRN: jest.fn() }));

function Child() {
  React.useEffect(() => {
    mockMounts += 1;
  }, []);
  return <div>Message</div>;
}

for (const os of ["ios", "android"]) {
  it(`resets ${os} scroll and zoom without remounting message content`, () => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    mockOS = os;
    mockMounts = 0;
    mockValues.length = 0;
    mockScrollTo.mockClear();
    mockSetNativeProps.mockClear();
    const container = document.createElement("div");
    const root = createRoot(container);
    const render = (id: string) =>
      act(() =>
        root.render(
          <MailZoomScrollView resetKey={id}>
            <Child />
          </MailZoomScrollView>,
        ),
      );
    render("first");
    if (os === "android") for (const value of mockValues) value.value = 3;
    render("second");
    expect(mockMounts).toBe(1);
    expect(mockScrollTo).toHaveBeenLastCalledWith({
      x: 0,
      y: 0,
      animated: false,
    });
    if (os === "ios")
      expect(mockSetNativeProps).toHaveBeenLastCalledWith({ zoomScale: 1 });
    else
      expect(mockValues.slice(0, 6).map(({ value }) => value)).toEqual([
        1, 1, 0, 0, 0, 0,
      ]);
    act(() => root.unmount());
  });
}
