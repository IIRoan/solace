/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { PasswordInput } from "./PasswordInput";

jest.mock("react-native", () => ({
  StyleSheet: { create: (styles: object) => styles },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  TextInput: ({
    value,
    secureTextEntry,
    testID,
  }: {
    value: string;
    secureTextEntry: boolean;
    testID: string;
  }) => (
    <input readOnly data-testid={testID} value={value} type={secureTextEntry ? "password" : "text"} />
  ),
  Pressable: ({
    accessibilityLabel,
    onPress,
  }: {
    accessibilityLabel: string;
    onPress: () => void;
  }) => <button aria-label={accessibilityLabel} onClick={onPress} />,
}));
jest.mock("@expo/vector-icons", () => ({ Feather: () => null }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({
    theme: jest.requireActual<typeof import("@workspace/design-tokens")>(
      "@workspace/design-tokens",
    ).nativeLightTheme,
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("hides the password until it is asked to show it", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<PasswordInput testID="password" value="example" />));
  const input = () => container.querySelector("input");
  const press = (label: string) =>
    act(() => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.click());

  expect(input()?.type).toBe("password");
  press("Show password");
  expect(input()?.type).toBe("text");
  expect(input()?.dataset.testid).toBe("password");
  press("Hide password");
  expect(input()?.type).toBe("password");
  act(() => root.unmount());
});
