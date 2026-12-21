/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useNotificationExtensionSync } from "./use-notification-extension-sync";
import {
  eraseObsoleteNotificationSecrets,
  clearNotificationExtensionSecrets,
  writeNotificationExtensionKeyRing,
} from "@workspace/native-core/lib/notification-extension-store";
import { syncNotificationMailPreviewAuth } from "@workspace/native-core/lib/notification-preview-auth";

let mockAuth = {
  isAuthenticated: false,
  isLoading: true,
  user: { id: "account-a" },
  session: { token: "session-a" },
};
let mockReady = false;
let mockScope: { accountId: string; generation: number } | null = { accountId: "account-a", generation: 1 };
let mockScopeListener: (() => void) | null = null;
let mockRegistrationListener: (() => void) | null = null;
const mockRemove = jest.fn();
const mockUnsubscribe = jest.fn();

jest.mock("react-native", () => ({
  Platform: { OS: "ios" },
  AppState: { addEventListener: () => ({ remove: mockRemove }) },
}));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({ useAuth: () => mockAuth }));
jest.mock("@workspace/native-core/providers/E2eeProvider", () => ({
  useE2ee: () => ({
    isEnabled: true,
    isReady: mockReady,
    runWithAccountKey: (run: () => Promise<void>) => run(),
  }),
}));
jest.mock("./use-user-time-format", () => ({ useUserTimeFormat: () => "24h" }));
jest.mock("./use-user-timezone", () => ({
  useUserTimezone: () => "Europe/Amsterdam",
}));
jest.mock("@workspace/native-core/lib/notification-title-crypto", () => ({
  exportNotificationKeyRing: async () => ["current", "retired"],
}));
jest.mock("@workspace/native-core/lib/notification-preview-auth", () => ({
  syncNotificationMailPreviewAuth: jest.fn(async () => undefined),
}));
jest.mock("@workspace/native-core/lib/notification-extension-store", () => ({
  eraseObsoleteNotificationSecrets: jest.fn(async () => undefined),
  clearNotificationExtensionSecrets: jest.fn(async () => undefined),
  writeNotificationExtensionKeyRing: jest.fn(),
  writeNotificationExtensionReminderFormat: jest.fn(async () => undefined),
}));
jest.mock("@workspace/native-core/lib/push-notifications", () => ({
  subscribeNativePushRegistration: (listener: () => void) => {
    mockRegistrationListener = listener;
    return mockUnsubscribe;
  },
}));
jest.mock("@workspace/native-core/lib/session-data-lifecycle", () => ({
  subscribeSessionDataScope: (listener: () => void) => {
    mockScopeListener = listener;
    return () => {
      mockScopeListener = null;
    };
  },
  captureSessionDataScope: (owner?: string) =>
    !owner || mockScope?.accountId === owner ? mockScope : null,
  isSessionDataScopeCurrent: (scope: unknown) => scope === mockScope,
}));

function Consumer({ calendar = false } = {}) {
  useNotificationExtensionSync({ mailAuth: !calendar, notificationKey: calendar });
  return null;
}

let root: Root;
beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mockAuth = {
    isAuthenticated: false,
    isLoading: true,
    user: { id: "account-a" },
    session: { token: "session-a" },
  };
  mockReady = false;
  mockScope = { accountId: "account-a", generation: 1 };
  mockRegistrationListener = null;
  mockScopeListener = null;
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
});

it("shares the reminder keyring and clears it on a direct account switch", async () => {
  mockAuth.isLoading = false;
  mockAuth.isAuthenticated = true;
  mockReady = true;
  await act(async () => root.render(<Consumer calendar />));
  expect(writeNotificationExtensionKeyRing).toHaveBeenCalledWith(
    ["current", "retired"],
    expect.any(Function),
  );
  expect(syncNotificationMailPreviewAuth).not.toHaveBeenCalled();
  mockScope = { accountId: "account-b", generation: 2 };
  await act(async () => mockScopeListener?.());
  expect(clearNotificationExtensionSecrets).toHaveBeenCalledTimes(1);
  mockAuth.user = { id: "account-b" };
  await act(async () => root.render(<Consumer calendar />));
  const writes = jest.mocked(writeNotificationExtensionKeyRing).mock;
  expect(writes.calls).toHaveLength(2);
  expect(writes.invocationCallOrder[1]).toBeGreaterThan(
    Math.max(...jest.mocked(clearNotificationExtensionSecrets).mock.invocationCallOrder),
  );
  expect(writes.calls[0]?.[1]?.()).toBe(false);
  expect(writes.calls[1]?.[1]?.()).toBe(true);
});

it("erases the full-cookie slot even while startup is loading or offline", async () => {
  await act(async () => root.render(<Consumer />));
  expect(eraseObsoleteNotificationSecrets).toHaveBeenCalled();
  expect(syncNotificationMailPreviewAuth).not.toHaveBeenCalled();
});

it("requests a credential on unlock and when registration supplies the first push token", async () => {
  mockAuth.isLoading = false;
  mockAuth.isAuthenticated = true;
  mockReady = true;
  await act(async () => root.render(<Consumer />));
  expect(syncNotificationMailPreviewAuth).toHaveBeenCalledTimes(1);
  await act(async () => mockRegistrationListener?.());
  expect(syncNotificationMailPreviewAuth).toHaveBeenCalledTimes(2);
});

it("invalidates an in-flight grant immediately on an account generation change", async () => {
  mockAuth.isLoading = false;
  mockAuth.isAuthenticated = true;
  mockReady = true;
  await act(async () => root.render(<Consumer />));
  const isCurrent = jest.mocked(syncNotificationMailPreviewAuth).mock
    .calls[0]?.[0];
  expect(isCurrent?.()).toBe(true);
  mockScope = { accountId: "account-b", generation: 2 };
  expect(isCurrent?.()).toBe(false);
});

it("cancels the registration subscription and late grant writes when unmounted", async () => {
  mockAuth.isLoading = false;
  mockAuth.isAuthenticated = true;
  mockReady = true;
  await act(async () => root.render(<Consumer />));
  const isCurrent = jest.mocked(syncNotificationMailPreviewAuth).mock
    .calls[0]?.[0];
  await act(async () => root.unmount());
  expect(isCurrent?.()).toBe(false);
  expect(mockRemove).toHaveBeenCalled();
  expect(mockUnsubscribe).toHaveBeenCalled();
});

it("erases the previous preview credential immediately when the session scope ends", async () => {
  await act(async () => root.render(<Consumer />));
  expect(clearNotificationExtensionSecrets).not.toHaveBeenCalled();
  mockScope = null;
  await act(async () => mockScopeListener?.());
  expect(clearNotificationExtensionSecrets).toHaveBeenCalledTimes(1);
});

it("keeps a saved preview grant through offline startup and first session activation", async () => {
  mockScope = null;
  await act(async () => root.render(<Consumer />));
  mockScope = { accountId: "account-a", generation: 2 };
  await act(async () => mockScopeListener?.());
  expect(clearNotificationExtensionSecrets).not.toHaveBeenCalled();
});
