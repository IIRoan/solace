/** @jest-environment jsdom */
import React, { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import * as Notifications from "expo-notifications";
import { PushProvider, usePushNotifications } from "./PushProvider";
import { registerNativePushDevice } from "@workspace/native-core/lib/push-notifications";
import {
  activateSessionData,
  suspendSessionData,
} from "@workspace/native-core/lib/session-data-lifecycle";

let mockAuth = { isAuthenticated: true, user: { id: "account-a" } };
let mockSession: { userId: string } | null = null;
const mockListeners = new Set<() => void>();
let mockTokenListener: ((token: { data: string }) => void) | null = null;
jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));
jest.mock("expo-constants", () => ({
  __esModule: true,
  default: { expoConfig: { ios: { bundleIdentifier: "onl.solace.mail" } } },
}));
jest.mock("expo-notifications", () => ({
  getPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  requestPermissionsAsync: jest.fn(),
  getDevicePushTokenAsync: jest.fn(async () => ({ data: "current-token" })),
  addPushTokenListener: (listener: (token: { data: string }) => void) => {
    mockTokenListener = listener;
    return {
      remove: () => {
        mockTokenListener = null;
      },
    };
  },
}));
jest.mock("./AuthProvider", () => ({ useAuth: () => mockAuth }));
jest.mock("@workspace/native-core/lib/e2ee-session", () => ({
  getActiveE2eeSession: () => mockSession,
  subscribeActiveE2eeSession: (listener: () => void) => {
    mockListeners.add(listener);
    return () => {
      mockListeners.delete(listener);
    };
  },
}));
jest.mock("@workspace/native-core/lib/push-notification-handler", () => ({
  registerForegroundPushNotificationHandler: jest.fn(),
}));
jest.mock("@workspace/native-core/lib/push-notifications", () => ({
  resolvePushDeviceMeta: () => ({
    platform: "ios",
    bundleId: "onl.solace.mail",
    environment: "production",
  }),
  registerNativePushDevice: jest.fn(async () => "registered"),
}));

let root: Root;
let push: ReturnType<typeof usePushNotifications>;
function Probe() {
  const value = usePushNotifications();
  useLayoutEffect(() => {
    push = value;
  }, [value]);
  return null;
}
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({ status: "granted" } as never);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mockAuth = { isAuthenticated: true, user: { id: "account-a" } };
  mockSession = null;
  activateSessionData("account-a");
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  suspendSessionData();
});
async function show() {
  await act(async () =>
    root.render(
      <PushProvider>
        <Probe />
      </PushProvider>,
    ),
  );
}
async function unlock(owner = "account-a") {
  await act(async () => {
    mockSession = { userId: owner };
    for (const listener of mockListeners) listener();
  });
}

it("registers on the first unlock without needing another foreground or token event", async () => {
  await show();
  expect(registerNativePushDevice).not.toHaveBeenCalled();
  expect(Notifications.getDevicePushTokenAsync).not.toHaveBeenCalled();
  await unlock();
  expect(registerNativePushDevice).toHaveBeenCalledWith(
    expect.objectContaining({
      token: "current-token",
      isCurrent: expect.any(Function),
    }),
  );
});

it("does not register through another account's encryption session", async () => {
  mockSession = { userId: "account-b" };
  await show();
  expect(registerNativePushDevice).not.toHaveBeenCalled();
});

it("discards a token lookup that completes after an account switch", async () => {
  let finish: (value: { type: "ios"; data: string }) => void = () => undefined;
  jest.mocked(Notifications.getDevicePushTokenAsync).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  mockSession = { userId: "account-a" };
  await show();
  await act(async () => {
    activateSessionData("account-b");
    mockAuth = { isAuthenticated: true, user: { id: "account-b" } };
    mockSession = { userId: "account-b" };
    for (const listener of mockListeners) listener();
    root.render(
      <PushProvider>
        <span />
      </PushProvider>,
    );
  });
  await act(async () => finish({ type: "ios", data: "stale-account-token" }));
  expect(registerNativePushDevice).toHaveBeenCalledTimes(1);
  expect(registerNativePushDevice).not.toHaveBeenCalledWith(
    expect.objectContaining({ token: "stale-account-token" }),
  );
});

it("keeps a token-change event newer than a pending startup lookup", async () => {
  let finish: (value: { type: "ios"; data: string }) => void = () => undefined;
  jest.mocked(Notifications.getDevicePushTokenAsync).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  mockSession = { userId: "account-a" };
  await show();
  await act(async () => mockTokenListener?.({ data: "current-token" }));
  await act(async () => finish({ type: "ios", data: "stale-startup-token" }));
  expect(Notifications.getDevicePushTokenAsync).toHaveBeenCalledTimes(1);
  expect(registerNativePushDevice).toHaveBeenCalledTimes(1);
  expect(registerNativePushDevice).toHaveBeenCalledWith(
    expect.objectContaining({ token: "current-token" }),
  );
});

it("leaves the iOS prompt to the app instead of asking at startup", async () => {
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({ status: "undetermined" } as never);
  mockSession = { userId: "account-a" };
  await show();

  expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(registerNativePushDevice).not.toHaveBeenCalled();
  expect(push.permissionStatus).toBe("undetermined");
  expect(push.permissionDenied).toBe(false);

  jest.mocked(Notifications.requestPermissionsAsync).mockResolvedValue({ status: "granted" } as never);
  await act(async () => {
    await push.refreshRegistration();
  });
  expect(Notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
  expect(push.permissionStatus).toBe("granted");
  expect(registerNativePushDevice).toHaveBeenCalledTimes(1);
});

it("reports a refused permission without registering the device", async () => {
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({ status: "denied" } as never);
  mockSession = { userId: "account-a" };
  await show();

  expect(push.permissionDenied).toBe(true);
  expect(registerNativePushDevice).not.toHaveBeenCalled();
});
