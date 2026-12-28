/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import * as Linking from "expo-linking";
import * as Updates from "expo-updates";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppUpdateToast } from "@workspace/native-core/components/AppUpdateToast";
import type { ToastOptions } from "@workspace/native-core/lib/toast-queue";
import { AppUpdateProvider, useAppUpdate } from "./AppUpdateProvider";

let mockAppStateListener: (state: string) => void = () => undefined;
let mockPending = false;
let mockWorkspaceReady = true;
const mockToast = jest.fn<void, [string, string, ToastOptions]>();

jest.mock("react-native", () => ({
  Alert: { alert: jest.fn() },
  Platform: { OS: "ios" },
  AppState: {
    addEventListener: (_: string, listener: (state: string) => void) => {
      mockAppStateListener = listener;
      return { remove: () => undefined };
    },
  },
}));
jest.mock("expo-linking", () => ({ clearInitialURL: jest.fn() }));
jest.mock("expo-updates", () => ({
  isEnabled: true,
  useUpdates: () => ({
    isRestarting: false,
    isDownloading: false,
    isUpdatePending: mockPending,
  }),
  checkForUpdateAsync: jest.fn(),
  fetchUpdateAsync: jest.fn(async () => ({})),
  reloadAsync: jest.fn(async () => undefined),
}));
jest.mock("./ThemeProvider", () => ({
  useTheme: () => ({ theme: { colors: { background: "#111", mutedForeground: "#999" } } }),
}));
jest.mock("./NavigationGuard", () => ({ useWorkspaceReady: () => mockWorkspaceReady }));
jest.mock("./ToastProvider", () => ({ useToast: () => ({ toast: mockToast }) }));

const client = new QueryClient();
let root: Root;
let update: ReturnType<typeof useAppUpdate>;

function Screen() {
  const value = useAppUpdate();
  React.useLayoutEffect(() => {
    update = value;
  }, [value]);
  return <AppUpdateToast />;
}

const show = () =>
  act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <AppUpdateProvider>
          <Screen />
        </AppUpdateProvider>
      </QueryClientProvider>,
    ),
  );
const leaveAndReturn = () =>
  act(async () => {
    mockAppStateListener("background");
    mockAppStateListener("active");
  });

beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mockPending = false;
  mockWorkspaceReady = true;
  jest.mocked(Updates.checkForUpdateAsync).mockResolvedValue({ isAvailable: true } as never);
  root = createRoot(document.createElement("div"));
});
afterEach(() => act(async () => root.unmount()));

it("downloads a newer update at launch without asking", async () => {
  await show();
  expect(Updates.fetchUpdateAsync).toHaveBeenCalledTimes(1);
  expect(mockToast).not.toHaveBeenCalled();
});

it("looks again on every return, and downloads nothing when nothing is newer", async () => {
  jest.mocked(Updates.checkForUpdateAsync).mockResolvedValue({ isAvailable: false } as never);
  await show();
  await leaveAndReturn();
  expect(Updates.checkForUpdateAsync).toHaveBeenCalledTimes(2);
  expect(Updates.fetchUpdateAsync).not.toHaveBeenCalled();
});

it("offers a downloaded update once, after the workspace opened, and restarts only when asked", async () => {
  mockPending = true;
  mockWorkspaceReady = false;
  await show();
  expect(mockToast).not.toHaveBeenCalled();

  mockWorkspaceReady = true;
  await show();
  await leaveAndReturn();
  await show();
  expect(mockToast).toHaveBeenCalledTimes(1);
  expect(Updates.reloadAsync).not.toHaveBeenCalled();

  const [message, , options] = mockToast.mock.calls[0]!;
  expect([message, options.action?.label, options.duration]).toEqual(["Update ready", "Restart", null]);
  options.action?.onPress();
  expect(Linking.clearInitialURL).toHaveBeenCalledTimes(1);
  expect(Updates.reloadAsync).toHaveBeenCalledTimes(1);
});

it("tells the user when the check they asked for fails, but never about a silent one", async () => {
  jest.mocked(Updates.checkForUpdateAsync).mockRejectedValue(new Error("offline"));
  await show();
  expect(update.lastCheck.status).toBe("idle");
  await act(async () => update.check());
  expect(update.lastCheck.status).toBe("failed");
});
