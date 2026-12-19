import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { useE2ee } from "@workspace/native-core/providers/E2eeProvider";
import { useUserTimeFormat } from "./use-user-time-format";
import { useUserTimezone } from "./use-user-timezone";
import {
  clearNotificationExtensionSecrets,
  clearNotificationExtensionMailPreviewAuth,
  clearLegacyNotificationMailAuth,
  writeNotificationExtensionKey,
  writeNotificationExtensionKeyRing,
  writeNotificationExtensionReminderFormat,
} from "@workspace/native-core/lib/notification-extension-store";
import { exportNotificationKeyRing } from "@workspace/native-core/lib/notification-title-crypto";
import { subscribeNativePushRegistration } from "@workspace/native-core/lib/push-notifications";
import {
  captureSessionDataScope,
  subscribeSessionDataScope,
  isSessionDataScopeCurrent,
} from "@workspace/native-core/lib/session-data-lifecycle";
import { syncNotificationMailPreviewAuth } from "@workspace/native-core/lib/notification-preview-auth";

/** Which secrets an app's notification extension needs; share nothing more than its pushes require. */
export interface NotificationExtensionSecrets {
  /** Scoped preview authorization, bound to this session and registered Mail device. */
  mailAuth: boolean;
  /** Notification key so the extension can decrypt reminder titles, with the account's time zone and format for their start. */
  notificationKey: boolean;
}

/** Keeps the notification extension's shared-keychain secrets in step with the session, cleared on sign-out. */
export function useNotificationExtensionSync({
  mailAuth,
  notificationKey,
}: NotificationExtensionSecrets): void {
  const { isAuthenticated, isLoading, user, session } = useAuth();
  const { isEnabled, isReady, runWithAccountKey } = useE2ee();
  const timeZone = useUserTimezone();
  const timeFormat = useUserTimeFormat();

  useEffect(() => {
    clearLegacyNotificationMailAuth().catch(() => undefined);
    let previous = captureSessionDataScope();
    return subscribeSessionDataScope(() => {
      const current = captureSessionDataScope();
      if (previous && current?.accountId !== previous.accountId)
        clearNotificationExtensionMailPreviewAuth().catch(() => undefined);
      previous = current;
    });
  }, []);

  useEffect(() => {
    if (Platform.OS !== "ios" || isLoading) {
      return;
    }
    if (!isAuthenticated) {
      // repo-rules-allow async-promise-handling: clearNotificationExtensionSecrets catches every delete internally.
      void clearNotificationExtensionSecrets();
      return;
    }
    if (!mailAuth || !isReady || !user) {
      return;
    }

    let cancelled = false;
    const scope = captureSessionDataScope(user.id);
    const isCurrent = () => !cancelled && isSessionDataScopeCurrent(scope);
    void syncNotificationMailPreviewAuth(isCurrent).catch(() => undefined);
    const unsubscribe = subscribeNativePushRegistration(() => {
      syncNotificationMailPreviewAuth(isCurrent).catch(() => undefined);
    });
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        void syncNotificationMailPreviewAuth(isCurrent).catch(() => undefined);
      }
    });
    return () => {
      cancelled = true;
      subscription.remove();
      unsubscribe();
    };
  }, [isAuthenticated, isLoading, isReady, mailAuth, user, session?.token]);

  useEffect(() => {
    if (
      !notificationKey ||
      Platform.OS !== "ios" ||
      !isAuthenticated ||
      !isReady ||
      !isEnabled ||
      !user
    ) {
      return;
    }
    let cancelled = false;
    const scope = captureSessionDataScope(user.id);
    const isCurrent = () => !cancelled && isSessionDataScopeCurrent(scope);
    void runWithAccountKey(async (accountKey) => {
      const keys = await exportNotificationKeyRing(accountKey);
      const current = keys[0];
      if (isCurrent() && current) {
        await writeNotificationExtensionKeyRing(keys, isCurrent);
        if (isCurrent())
          await writeNotificationExtensionKey(current, isCurrent);
      }
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [
    isAuthenticated,
    isEnabled,
    isReady,
    notificationKey,
    runWithAccountKey,
    user,
  ]);

  useEffect(() => {
    if (
      !notificationKey ||
      Platform.OS !== "ios" ||
      !isAuthenticated ||
      !user
    ) {
      return;
    }
    const scope = captureSessionDataScope(user.id);
    void writeNotificationExtensionReminderFormat(
      { timeZone, timeFormat },
      () => isSessionDataScopeCurrent(scope),
    ).catch(() => undefined);
  }, [isAuthenticated, notificationKey, timeFormat, timeZone, user]);
}
