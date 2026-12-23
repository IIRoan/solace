/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MutationObserver, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NotFoundScreen } from "./NotFoundScreen";

type AlertButton = { text: string; onPress?: () => void };
const mockAlert = jest.fn<void, [string, string, AlertButton[]]>();
const mockSignOut = jest.fn(async () => undefined);
const mockReplace = jest.fn();

jest.mock("react-native", () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    ActivityIndicator: () => null,
    Alert: { alert: (...args: Parameters<typeof mockAlert>) => mockAlert(...args) },
    Pressable: ({ children, onPress, accessibilityLabel }: { children?: ReactNode; onPress?: () => void; accessibilityLabel?: string }) => (
      <button type="button" aria-label={accessibilityLabel} onClick={onPress}>{children}</button>
    ),
    StyleSheet: { create: (styles: unknown) => styles },
    Text: Box,
    View: Box,
  };
});
jest.mock("expo-router", () => ({ useRouter: () => ({ replace: mockReplace }) }));
jest.mock("react-native-safe-area-context", () => ({ SafeAreaView: ({ children }: { children?: ReactNode }) => <main>{children}</main> }));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({ useAuth: () => ({ signOut: mockSignOut, isAuthenticated: true }) }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({ theme: jest.requireActual("@workspace/design-tokens").nativeLightTheme }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("warns about unsaved changes before it signs out", async () => {
  const client = new QueryClient();
  const container = document.createElement("div");
  const root = createRoot(container);
  let save: () => void = () => undefined;
  const saving = new MutationObserver(client, { mutationFn: () => new Promise<void>((resolve) => { save = resolve; }) }).mutate();
  await act(async () =>
    root.render(<QueryClientProvider client={client}><NotFoundScreen homeRoute="/mail" homeLabel="Mail" /></QueryClientProvider>),
  );
  await act(async () => container.querySelector<HTMLButtonElement>("[aria-label='Sign out']")?.click());
  const [, detail, buttons] = mockAlert.mock.calls[0] ?? [];
  expect(detail).toContain("aren't saved or sent yet");
  expect(mockSignOut).not.toHaveBeenCalled();
  await act(async () => buttons?.find(({ text }) => text === "Sign Out")?.onPress?.());
  expect(mockSignOut).toHaveBeenCalledTimes(1);
  expect(mockReplace).toHaveBeenCalledTimes(1);
  await act(async () => { save(); await saving; });
  await act(async () => root.unmount());
  client.clear();
});
