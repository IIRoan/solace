/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { SheetItem, SheetMessage } from "./SheetSections";

const mockAnnounce = jest.fn();

jest.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: (text: string) => mockAnnounce(text) },
  Platform: { OS: "ios" },
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children, accessibilityRole }: { children?: ReactNode; accessibilityRole?: string }) => (
    <span role={accessibilityRole}>{children}</span>
  ),
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress: () => void;
    accessibilityLabel: string;
  }) => (
    <button aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
jest.mock("@expo/vector-icons", () => ({ Feather: () => null }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0 }),
}));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({
    theme: jest.requireActual<typeof import("@workspace/design-tokens")>(
      "@workspace/design-tokens",
    ).nativeLightTheme,
  }),
}));
jest.mock("@workspace/native-core/components/BottomSheet", () => ({ BottomSheetScrollView: () => null }));
jest.mock("@workspace/native-core/components/ui/Switch", () => ({ Switch: () => null }));
jest.mock("@workspace/native-core/components/mail/mail-ui", () => ({
  MAIL_ICON: { sheet: 20, sheetAccessory: 16 },
  useMailSkin: () => ({}),
}));

test("an error under a form is announced, a hint is not", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<SheetMessage text="Optional" />));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  act(() => root.render(<SheetMessage text="Wrong password" tone="destructive" />));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Wrong password");
  expect(mockAnnounce.mock.calls).toEqual([["Wrong password"]]);
  act(() => root.unmount());
});

test("a leading action remains outside the row's accessible button and acts independently", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement("div");
  const root = createRoot(container);
  const open = jest.fn();
  const toggle = jest.fn();
  try {
    act(() =>
      root.render(
        <SheetItem
          label="Calendar"
          onPress={open}
          leadingAction={
            <button
              role="checkbox"
              aria-checked="true"
              aria-label="Show Calendar"
              onClick={toggle}
            >
              Visible
            </button>
          }
        />,
      ),
    );
    const checkbox =
      container.querySelector<HTMLButtonElement>('[role="checkbox"]');
    const row = container.querySelector<HTMLButtonElement>(
      '[aria-label="Calendar"]',
    );
    expect(checkbox).not.toBeNull();
    expect(row).not.toBeNull();
    expect(row?.contains(checkbox)).toBe(false);
    act(() => checkbox?.click());
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    act(() => row?.click());
    expect(open).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
  }
});
