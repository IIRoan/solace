/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import * as Linking from "expo-linking";
import * as Updates from "expo-updates";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Alert, type AlertButton } from "react-native";
import { AppUpdateToast } from "@workspace/native-core/components/AppUpdateToast";
import { activateSessionData, suspendSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import type { ToastOptions } from "@workspace/native-core/lib/toast-queue";
import { AppUpdateProvider, useAppUpdate } from "./AppUpdateProvider";

let mockAppStateListener: (state: string) => void = () => undefined;
let mockPending = false;
let mockWorkspaceReady = true;
let mockNewAccount = false;
let mockPermission = "granted";
const mockToast = jest.fn<void, [string, string, ToastOptions]>();

jest.mock("react-native", () => ({
  Alert: { alert: jest.fn() },
  Platform: { OS: "ios" },
  AppState: {
    addEventListener: (_: string, listener: (state: string) => void) => {
      mockAppStateListener = listener;
      return { remove: () => { mockAppStateListener = () => undefined; } };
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
jest.mock("./AuthProvider", () => ({ useAuth: () => ({ isNewAccount: mockNewAccount }) }));
jest.mock("./PushProvider", () => ({ usePushNotifications: () => ({ permissionStatus: mockPermission }) }));
jest.mock("./ToastProvider", () => ({ useToast: () => ({ toast: mockToast }) }));

let client: QueryClient;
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
const press = (label: string) =>
  act(async () => {
    const buttons: AlertButton[] = jest.mocked(Alert.alert).mock.lastCall?.[2] ?? [];
    buttons.find(({ text }) => text === label)?.onPress?.();
  });
const tapRestart = () => act(async () => mockToast.mock.lastCall?.[2].action?.onPress());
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
  mockNewAccount = false;
  mockPermission = "granted";
  client = new QueryClient();
  suspendSessionData();
  activateSessionData("user");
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
  await tapRestart();
  expect(Linking.clearInitialURL).toHaveBeenCalledTimes(1);
  expect(Updates.reloadAsync).toHaveBeenCalledTimes(1);
});

it("offers it again only in a new session, not when the workspace starts up again", async () => {
  mockPending = true;
  await show();
  for (const ready of [false, true]) {
    mockWorkspaceReady = ready;
    await show();
  }
  await act(async () => root.unmount());
  root = createRoot(document.createElement("div"));
  await show();
  expect(mockToast).toHaveBeenCalledTimes(1);

  await act(async () => root.unmount());
  suspendSessionData();
  activateSessionData("user");
  root = createRoot(document.createElement("div"));
  await show();
  expect(mockToast).toHaveBeenCalledTimes(2);
});

it("waits for the recovery kit and notification drawers of a first run", async () => {
  mockPending = true;
  mockNewAccount = true;
  await show();
  mockNewAccount = false;
  for (const permission of ["unknown", "undetermined"]) {
    mockPermission = permission;
    await show();
  }
  expect(mockToast).not.toHaveBeenCalled();
  mockPermission = "denied";
  await show();
  expect(mockToast).toHaveBeenCalledTimes(1);
});

it("looks for nothing newer while an update waits, which would hold up the restart", async () => {
  await show();
  mockPending = true;
  await show();
  await leaveAndReturn();
  expect(Updates.checkForUpdateAsync).toHaveBeenCalledTimes(1);
});

it("offers the restart again after Cancel, and restarts over unsaved work only when told to", async () => {
  mockPending = true;
  client.getMutationCache().build(client, { mutationFn: () => new Promise(() => undefined) }).execute(undefined).catch(() => undefined);
  await show();
  await tapRestart();
  expect(Updates.reloadAsync).not.toHaveBeenCalled();
  await press("Cancel");
  expect(mockToast).toHaveBeenCalledTimes(2);
  await tapRestart();
  await press("Restart");
  expect(Updates.reloadAsync).toHaveBeenCalledTimes(1);
});

it("restarts once however often it is tapped, and says so when that fails", async () => {
  mockPending = true;
  let fail: (error: Error) => void = () => undefined;
  jest.mocked(Updates.reloadAsync).mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
  await show();
  await act(async () => update.restart());
  expect(update.phase).toBe("restarting");
  await act(async () => update.restart());
  expect(Updates.reloadAsync).toHaveBeenCalledTimes(1);
  await act(async () => fail(new Error("no database")));
  expect(jest.mocked(Alert.alert).mock.lastCall?.[0]).toBe("Couldn't restart");
  expect(update.phase).toBe("ready");
});

it("tries a failed download again on the next return and forgets the failure then", async () => {
  jest.mocked(Updates.fetchUpdateAsync).mockRejectedValueOnce(new Error("offline"));
  await show();
  jest.mocked(Updates.checkForUpdateAsync).mockRejectedValueOnce(new Error("offline"));
  await act(async () => update.check());
  expect(update.lastCheck.status).toBe("failed");
  await leaveAndReturn();
  expect(Updates.fetchUpdateAsync).toHaveBeenCalledTimes(2);
  expect(update.lastCheck.status).toBe("idle");
});

it("tells the user when the check they asked for fails, but never about a silent one", async () => {
  jest.mocked(Updates.checkForUpdateAsync).mockRejectedValue(new Error("offline"));
  await show();
  expect(update.lastCheck.status).toBe("idle");
  await act(async () => update.check());
  expect(update.lastCheck.status).toBe("failed");
});
