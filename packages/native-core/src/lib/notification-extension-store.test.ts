import { describe, expect, it } from "@jest/globals";
import * as SecureStore from "expo-secure-store";
import {
  clearNotificationExtensionSecrets,
  resolveNotificationExtensionOptions,
  writeNotificationExtensionReminderFormat,
  writeNotificationExtensionKeyRing,
  writeNotificationExtensionMailPreviewAuth,
  eraseObsoleteNotificationSecrets,
} from "./notification-extension-store";

jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));

jest.mock("expo-constants", () => ({
  __esModule: true,
  default: {
    expoConfig: {
      extra: {
        notificationExtension: {
          appGroup: "group.onl.solace.calendar",
          keychainService: "onl.solace.notification-extension",
        },
      },
    },
  },
}));

jest.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 2,
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

const extra = {
  notificationExtension: {
    appGroup: "group.onl.solace.calendar",
    keychainService: "onl.solace.notification-extension",
  },
};

describe("resolveNotificationExtensionOptions", () => {
  it("targets the App Group keychain with a lock-screen-safe accessibility", () => {
    expect(
      resolveNotificationExtensionOptions({ platform: "ios", extra }),
    ).toEqual({
      accessGroup: "group.onl.solace.calendar",
      keychainService: "onl.solace.notification-extension",
      keychainAccessible: 2,
    });
  });

  it("is disabled off iOS or without extension config", () => {
    expect(
      resolveNotificationExtensionOptions({ platform: "android", extra }),
    ).toBeNull();
    expect(
      resolveNotificationExtensionOptions({ platform: "ios", extra: {} }),
    ).toBeNull();
    expect(
      resolveNotificationExtensionOptions({
        platform: "ios",
        extra: { notificationExtension: { appGroup: "group.x" } },
      }),
    ).toBeNull();
  });
});

describe("writeNotificationExtensionReminderFormat", () => {
  it("shares the account's zone and time format under the item the extension reads, and clears it on sign-out", async () => {
    await writeNotificationExtensionReminderFormat({
      timeZone: "America/New_York",
      timeFormat: "12h",
    });

    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(
      "reminder_format",
      JSON.stringify({ timeZone: "America/New_York", timeFormat: "12h" }),
      expect.objectContaining({ accessGroup: "group.onl.solace.calendar" }),
    );

    await clearNotificationExtensionSecrets();
    expect(
      jest.mocked(SecureStore.deleteItemAsync).mock.calls.map(([key]) => key),
    ).toContain("reminder_format");
  });
});

it("shares both reminder-key generations and clears them on sign-out", async () => {
  jest.clearAllMocks();
  await writeNotificationExtensionKeyRing([
    "current-derived-key",
    "retired-derived-key",
  ]);
  expect(SecureStore.setItemAsync).toHaveBeenCalledTimes(1);
  expect(SecureStore.setItemAsync).toHaveBeenCalledWith(
    "notification_keys_v2",
    JSON.stringify(["current-derived-key", "retired-derived-key"]),
    expect.objectContaining({ accessGroup: "group.onl.solace.calendar" }),
  );
  await clearNotificationExtensionSecrets();
  expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(
    "notification_keys_v2",
    expect.objectContaining({ accessGroup: "group.onl.solace.calendar" }),
  );
});

it("clears a key write already in progress before sign-out finishes", async () => {
  const operations: string[] = [];
  let release: () => void = () => undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const read = jest.mocked(SecureStore.getItemAsync);
  const write = jest.mocked(SecureStore.setItemAsync);
  const remove = jest.mocked(SecureStore.deleteItemAsync);
  read.mockImplementationOnce(async () => {
    await pending;
    return null;
  });
  write.mockImplementationOnce(async () => {
    operations.push("write");
  });
  remove.mockImplementation(async () => {
    operations.push("delete");
  });
  const storing = writeNotificationExtensionKeyRing(["retired-key"]);
  const clearing = clearNotificationExtensionSecrets();
  release();
  await Promise.all([storing, clearing]);
  expect(operations).toEqual([
    "write",
    "delete",
    "delete",
    "delete",
    "delete",
    "delete",
  ]);
  jest.clearAllMocks();
});

it("stores only a scoped preview credential and erases the legacy session slot", async () => {
  jest.clearAllMocks();
  const auth = {
    apiBaseUrl: "https://api.example.com",
    token: "np1.scoped-preview",
    expiresAt: "2030-01-01T00:00:00.000Z",
  };
  await eraseObsoleteNotificationSecrets();
  expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(
    "notification_key",
    expect.any(Object),
  );
  expect(SecureStore.deleteItemAsync).toHaveBeenCalledTimes(2);
  await writeNotificationExtensionMailPreviewAuth(auth, () => true);
  expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(
    "mail_auth",
    expect.any(Object),
  );
  expect(SecureStore.setItemAsync).toHaveBeenCalledWith(
    "mail_preview_auth_v1",
    JSON.stringify(auth),
    expect.any(Object),
  );
});

it("discards a queued credential when its account switches during the keychain read", async () => {
  jest.clearAllMocks();
  let release: () => void = () => undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest.mocked(SecureStore.getItemAsync).mockImplementationOnce(async () => {
    await pending;
    return null;
  });
  let current = true;
  const storing = writeNotificationExtensionMailPreviewAuth(
    {
      apiBaseUrl: "https://api.example.com",
      token: "np1.account-a",
      expiresAt: "2030-01-01T00:00:00.000Z",
    },
    () => current,
  );
  await Promise.resolve();
  current = false;
  release();
  await storing;
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
});

it("does not write a reminder key after its account scope has ended", async () => {
  await writeNotificationExtensionKeyRing(["stale-key"], () => false);
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
});
