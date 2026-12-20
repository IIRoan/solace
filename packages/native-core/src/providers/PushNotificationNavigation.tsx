import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { Platform } from "react-native";
import * as Notifications from "expo-notifications";
import { useRouter } from "expo-router";
import { useAuth } from "./AuthProvider";
import { queryClient } from "./QueryProvider";
import {
  extractPushTapData,
  type PushTapHandler,
  type PushTapData,
} from "@workspace/native-core/lib/push-notifications";

let consumedLaunchNotificationResponse = false;
let launchNotificationResponse: Promise<Notifications.NotificationResponse | null> | null =
  null;

async function consumeLaunchNotificationResponse(
  openFromNotification: (
    notification: Notifications.Notification | null | undefined,
  ) => boolean,
): Promise<void> {
  if (consumedLaunchNotificationResponse) {
    return;
  }
  launchNotificationResponse ??=
    Notifications.getLastNotificationResponseAsync();
  const lastResponse = await launchNotificationResponse;
  if (consumedLaunchNotificationResponse) return;
  if (!lastResponse || openFromNotification(lastResponse.notification)) {
    consumedLaunchNotificationResponse = true;
    launchNotificationResponse = null;
  }
}

export function PushNotificationNavigation({
  navigationReady,
  handler,
}: {
  navigationReady: boolean;
  handler: PushTapHandler;
}): null {
  const { isAuthenticated } = useAuth();
  const router = useRouter();
  const routerRef = useRef(router);
  const navigationReadyRef = useRef(navigationReady);
  const handledTapIdsRef = useRef(new Set<string>());
  const pendingTapRef = useRef<PushTapData | null>(null);
  const handlerRef = useRef(handler);
  useLayoutEffect(() => {
    routerRef.current = router;
    navigationReadyRef.current = navigationReady;
    handlerRef.current = handler;
  }, [router, navigationReady, handler]);

  const navigate = useCallback((data: PushTapData) => {
    const route = handlerRef.current.route(data, queryClient);
    handlerRef.current.invalidate(queryClient, data);
    if (route) routerRef.current.replace(route as never);
  }, []);

  const openFromNotification = useCallback(
    (notification: Notifications.Notification | null | undefined) => {
      const identifier = notification?.request.identifier;
      if (identifier) {
        if (handledTapIdsRef.current.has(identifier)) {
          return;
        }
        handledTapIdsRef.current.add(identifier);
      }

      const data = extractPushTapData(notification);
      // A cold launch must resolve the destination against the restored mailbox.
      if (navigationReadyRef.current) navigate(data);
      else pendingTapRef.current = data;
    },
    [navigate],
  );

  useEffect(() => {
    if (!isAuthenticated) pendingTapRef.current = null;
    if (!navigationReady || !pendingTapRef.current) return;
    const data = pendingTapRef.current;
    pendingTapRef.current = null;
    navigate(data);
  }, [isAuthenticated, navigationReady, navigate]);

  useEffect(() => {
    if (!isAuthenticated || Platform.OS !== "ios") {
      return;
    }

    let active = true;
    const openWhileActive = (
      notification: Notifications.Notification | null | undefined,
    ) => {
      if (!active) return false;
      openFromNotification(notification);
      return true;
    };
    const responseSubscription =
      Notifications.addNotificationResponseReceivedListener((response) => {
        openWhileActive(response.notification);
      });

    void consumeLaunchNotificationResponse(openWhileActive).catch(() => {});

    return () => {
      active = false;
      responseSubscription.remove();
    };
  }, [isAuthenticated, openFromNotification]);

  return null;
}
