/** Only these secrets go in the keychain access group shared with the notification extension. */
import * as SecureStore from "expo-secure-store";
import Constants from "expo-constants";
import { Platform } from "react-native";
import type { TimeFormat } from "@workspace/calendar-core";

/** Must match `SharedKeychain` in plugins/notification-service-extension. */
export const NOTIFICATION_EXTENSION_ITEMS = {
  notificationKeys: "notification_keys_v2",
  mailPreviewAuth: "mail_preview_auth_v1",
  reminderFormat: "reminder_format",
} as const;

export type NotificationExtensionMailPreviewAuth = {
  apiBaseUrl: string;
  token: string;
  expiresAt: string;
};

let storageQueue = Promise.resolve();

function withStorage<T>(run: () => Promise<T>): Promise<T> {
  const operation = storageQueue.then(run);
  storageQueue = operation.then(
    () => undefined,
    () => undefined,
  );
  return operation;
}

export function resolveNotificationExtensionOptions(input: {
  platform: string;
  extra: unknown;
}): SecureStore.SecureStoreOptions | null {
  if (
    input.platform !== "ios" ||
    !input.extra ||
    typeof input.extra !== "object"
  ) {
    return null;
  }
  const config = (input.extra as { notificationExtension?: unknown })
    .notificationExtension as
    { appGroup?: unknown; keychainService?: unknown } | undefined;
  if (
    typeof config?.appGroup !== "string" ||
    !config.appGroup ||
    typeof config.keychainService !== "string" ||
    !config.keychainService
  ) {
    return null;
  }
  return {
    accessGroup: config.appGroup,
    keychainService: config.keychainService,
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  };
}

function sharedOptions(): SecureStore.SecureStoreOptions | null {
  return resolveNotificationExtensionOptions({
    platform: Platform.OS,
    extra: Constants.expoConfig?.extra,
  });
}

async function writeItem(
  key: string,
  value: string,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  const options = sharedOptions();
  if (!options) {
    return;
  }
  await withStorage(async () => {
    if (!isCurrent()) return;
    const current = await SecureStore.getItemAsync(key, options);
    if (!isCurrent()) return;
    if (current !== value) {
      await SecureStore.setItemAsync(key, value, options);
      if (!isCurrent()) await SecureStore.deleteItemAsync(key, options);
    }
  });
}

/** Only derived notification keys reach the extension, including one retired generation for pending reminders. */
export async function writeNotificationExtensionKeyRing(
  keys: string[],
  isCurrent: () => boolean = () => true,
): Promise<void> {
  await writeItem(
    NOTIFICATION_EXTENSION_ITEMS.notificationKeys,
    JSON.stringify(keys),
    isCurrent,
  );
}

/** The account's zone and 12/24-hour choice, so a reminder's start reads as it does in the app. */
export async function writeNotificationExtensionReminderFormat(
  format: {
    timeZone: string;
    timeFormat: TimeFormat;
  },
  isCurrent: () => boolean = () => true,
): Promise<void> {
  await writeItem(
    NOTIFICATION_EXTENSION_ITEMS.reminderFormat,
    JSON.stringify(format),
    isCurrent,
  );
}

export async function writeNotificationExtensionMailPreviewAuth(
  auth: NotificationExtensionMailPreviewAuth,
  isCurrent: () => boolean,
): Promise<void> {
  await writeItem(
    NOTIFICATION_EXTENSION_ITEMS.mailPreviewAuth,
    JSON.stringify(auth),
    isCurrent,
  );
}

/** Keychain items survive app upgrades and reinstalls. These names are deletion-only. */
const obsoleteItems = ["notification_key", "mail_auth"];

function eraseItems(items: string[]): Promise<void> {
  const options = sharedOptions();
  if (!options) return Promise.resolve();
  return withStorage(async () => {
    await Promise.all(
      items.map((key) => SecureStore.deleteItemAsync(key, options).catch(() => undefined)),
    );
  });
}

export function eraseObsoleteNotificationSecrets(): Promise<void> {
  return eraseItems(obsoleteItems);
}

export function clearNotificationExtensionSecrets(): Promise<void> {
  return eraseItems([...Object.values(NOTIFICATION_EXTENSION_ITEMS), ...obsoleteItems]);
}
