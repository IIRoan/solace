import { GestureHandlerRootView } from "react-native-gesture-handler";
import { Stack } from "expo-router";
import "@workspace/native-core/lib/install-native-crypto";
import "@workspace/native-core/lib/reanimated-logger";
import { QueryProvider } from "@workspace/native-core/providers/QueryProvider";
import { AuthProvider } from "@workspace/native-core/providers/AuthProvider";
import { PushProvider } from "@workspace/native-core/providers/PushProvider";
import { ThemeProvider } from "@workspace/native-core/providers/ThemeProvider";
import { AppErrorBoundary } from "@workspace/native-core/components/AppErrorBoundary";
import { AppUpdateProvider } from "@workspace/native-core/providers/AppUpdateProvider";
import { AppUpdateScreen } from "@workspace/native-core/components/settings/AppUpdateScreen";
import { E2eeProvider } from "@workspace/native-core/providers/E2eeProvider";
import { ToastProvider } from "@workspace/native-core/providers/ToastProvider";
import { CommandPaletteProvider } from "@workspace/native-core/providers/CommandPaletteProvider";
import {
  AuthenticatedChrome,
  NavigationGuard,
} from "@workspace/native-core/providers/NavigationGuard";
import type { NotificationExtensionSecrets } from "@workspace/native-core/hooks/use-notification-extension-sync";
import {
  NATIVE_ROOT_NON_GESTURE_SCREEN_OPTIONS,
  NATIVE_STACK_SCREEN_OPTIONS,
} from "@workspace/native-core/lib/navigation-routes";
import { MailComposeProvider } from "../src/providers/MailComposeProvider";
import { MailSelectionProvider } from "../src/providers/MailSelectionProvider";
import { MailTrustReview } from "../src/components/mail/MailTrustReview";
import { CommandPalette } from "../src/components/CommandPalette";
import { MAIL_HOME_ROUTE, MAIL_PUSH_TAP_HANDLER } from "../src/lib/mail-routes";
import {
  MAIL_AUTH_LIFECYCLE,
  prepareMailSession,
  restoreMailSession,
} from "../src/lib/mail-session";

/** Mail pushes carry opaque job ids, so the extension uses only a scoped preview credential. */
const NOTIFICATION_EXTENSION_SECRETS: NotificationExtensionSecrets = {
  mailAuth: true,
  notificationKey: false,
};

function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <QueryProvider>
        <AuthProvider lifecycle={MAIL_AUTH_LIFECYCLE}>
          <PushProvider>
            <ThemeProvider>
              <AppErrorBoundary>
                <AppUpdateProvider>
                  <AppUpdateScreen />
                  <E2eeProvider>
                    <MailSelectionProvider>
                      <NavigationGuard
                        homeRoute={MAIL_HOME_ROUTE}
                        prepareSession={prepareMailSession}
                        restoreSession={restoreMailSession}
                        pushTapHandler={MAIL_PUSH_TAP_HANDLER}
                        migrateMailKeys
                        notificationExtensionSecrets={
                          NOTIFICATION_EXTENSION_SECRETS
                        }
                      >
                        <ToastProvider>
                          <MailComposeProvider>
                            <CommandPaletteProvider>
                              <Stack screenOptions={NATIVE_STACK_SCREEN_OPTIONS}>
                                <Stack.Screen
                                  name="index"
                                  options={NATIVE_ROOT_NON_GESTURE_SCREEN_OPTIONS}
                                />
                                <Stack.Screen
                                  name="(auth)"
                                  options={NATIVE_ROOT_NON_GESTURE_SCREEN_OPTIONS}
                                />
                                <Stack.Screen
                                  name="mail"
                                  options={NATIVE_ROOT_NON_GESTURE_SCREEN_OPTIONS}
                                />
                              </Stack>
                              <AuthenticatedChrome>
                                <CommandPalette />
                                <MailTrustReview />
                              </AuthenticatedChrome>
                            </CommandPaletteProvider>
                          </MailComposeProvider>
                        </ToastProvider>
                      </NavigationGuard>
                    </MailSelectionProvider>
                  </E2eeProvider>
                </AppUpdateProvider>
              </AppErrorBoundary>
            </ThemeProvider>
          </PushProvider>
        </AuthProvider>
      </QueryProvider>
    </GestureHandlerRootView>
  );
}

export default RootLayout;
