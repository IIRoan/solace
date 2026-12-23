import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useRef,
  useSyncExternalStore,
} from "react";
import { Platform } from "react-native";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { useAuth } from "./AuthProvider";
import {
  getActiveE2eeSession,
  subscribeActiveE2eeSession,
} from "@workspace/native-core/lib/e2ee-session";
import {
  captureSessionDataScope,
  isSessionDataScopeCurrent,
} from "@workspace/native-core/lib/session-data-lifecycle";
import { registerForegroundPushNotificationHandler } from "@workspace/native-core/lib/push-notification-handler";
import {
  registerNativePushDevice,
  resolvePushDeviceMeta,
} from "@workspace/native-core/lib/push-notifications";

registerForegroundPushNotificationHandler();

/** "undetermined" means iOS has not asked yet on this device. */
type PushPermissionStatus = "unknown" | "undetermined" | "granted" | "denied";

interface PushContextValue {
  permissionStatus: PushPermissionStatus;
  permissionDenied: boolean;
  /** Registers this device again, asking for permission first when iOS has not asked yet. */
  refreshRegistration: () => Promise<boolean>;
}

const PushContext = createContext<PushContextValue | null>(null);

async function syncDeviceToken(
  isCurrent: () => boolean,
  suppliedToken?: string,
): Promise<boolean> {
  if (Platform.OS !== "ios" || !isCurrent()) return false;

  const meta = resolvePushDeviceMeta({
    platform: Platform.OS,
    bundleId: Constants.expoConfig?.ios?.bundleIdentifier,
    appVariant:
      typeof Constants.expoConfig?.extra?.appVariant === "string"
        ? Constants.expoConfig.extra.appVariant
        : null,
  });
  if (!meta) return false;

  const data =
    suppliedToken ?? (await Notifications.getDevicePushTokenAsync()).data;
  const token = typeof data === "string" ? data.trim() : "";
  if (!token || !isCurrent()) return false;

  await registerNativePushDevice({ token, meta, isCurrent });
  return isCurrent();
}

export function PushProvider({
  children,
}: {
  children: React.ReactNode;
}): React.ReactNode {
  const { isAuthenticated, user } = useAuth();
  const encryptionSession = useSyncExternalStore(
    subscribeActiveE2eeSession,
    getActiveE2eeSession,
    () => null,
  );
  const ready = Boolean(
    isAuthenticated && user && encryptionSession?.userId === user.id,
  );
  const tokenAttempt = useRef(0);
  const latestRegistration = useRef<Promise<boolean> | null>(null);
  const currentAttempt = useCallback(() => {
    const scope = captureSessionDataScope(user?.id);
    const attempt = ++tokenAttempt.current;
    return () =>
      ready &&
      attempt === tokenAttempt.current &&
      isSessionDataScopeCurrent(scope) &&
      getActiveE2eeSession() === encryptionSession;
  }, [ready, encryptionSession, user?.id]);
  const [permissionStatus, setPermissionStatus] =
    useState<PushPermissionStatus>("unknown");

  const refreshPermission = useCallback(async (ask: boolean): Promise<boolean> => {
    if (Platform.OS !== "ios") {
      setPermissionStatus("denied");
      return false;
    }

    let { status } = await Notifications.getPermissionsAsync();
    if (status !== "granted" && ask) {
      ({ status } = await Notifications.requestPermissionsAsync());
    }
    setPermissionStatus(status);
    return status === "granted";
  }, []);

  const syncRegistration = useCallback(
    ({
      ask,
      suppliedToken,
    }: {
      ask: boolean;
      suppliedToken?: string;
    }): Promise<boolean> => {
      const isCurrent = currentAttempt();
      const run = async () => {
        if (!isCurrent()) return false;
        const granted = await refreshPermission(ask);
        if (!granted || !isCurrent()) return false;
        return syncDeviceToken(isCurrent, suppliedToken);
      };
      const completion: Promise<boolean> = run()
        .catch(() => false)
        .then((result) => {
          const latest = latestRegistration.current;
          if (
            !result &&
            latest &&
            latest !== completion &&
            getActiveE2eeSession() === encryptionSession
          )
            return latest;
          return result;
        });
      latestRegistration.current = completion;
      return completion;
    },
    [currentAttempt, refreshPermission, encryptionSession],
  );

  useEffect(() => {
    if (!ready || Platform.OS !== "ios") return;
    const tokenSubscription = Notifications.addPushTokenListener(
      (deviceToken) => {
        if (typeof deviceToken.data !== "string" || !deviceToken.data.trim())
          return;
        syncRegistration({
          ask: false,
          suppliedToken: deviceToken.data.trim(),
        }).catch(() => undefined);
      },
    );
    syncRegistration({ ask: false }).catch(() => undefined);
    return () => {
      tokenAttempt.current += 1;
      tokenSubscription.remove();
    };
  }, [ready, syncRegistration]);

  const value = useMemo<PushContextValue>(
    () => ({
      permissionStatus,
      permissionDenied: permissionStatus === "denied",
      refreshRegistration: () => syncRegistration({ ask: true }),
    }),
    [permissionStatus, syncRegistration],
  );

  return <PushContext.Provider value={value}>{children}</PushContext.Provider>;
}

export function usePushNotifications(): PushContextValue {
  const ctx = useContext(PushContext);
  if (!ctx) {
    throw new Error("usePushNotifications must be used within a PushProvider");
  }
  return ctx;
}
