import { GestureHandlerRootView } from "react-native-gesture-handler";
import { Stack } from "expo-router";
import "@workspace/native-core/lib/install-native-crypto";
import "@workspace/native-core/lib/reanimated-logger";
import { QueryProvider } from "@workspace/native-core/providers/QueryProvider";
import {
  AuthProvider,
  type AuthLifecycle,
} from "@workspace/native-core/providers/AuthProvider";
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
import { FirstRunPrompts } from "@workspace/native-core/components/FirstRunPrompts";
import type { NotificationExtensionSecrets } from "@workspace/native-core/hooks/use-notification-extension-sync";
import {
  NATIVE_ROOT_NON_GESTURE_SCREEN_OPTIONS,
  NATIVE_STACK_SCREEN_OPTIONS,
} from "@workspace/native-core/lib/navigation-routes";
import { SheetProvider } from "@/providers/SheetProvider";
import { CalendarViewProvider } from "@/providers/CalendarViewProvider";
import { CommandPalette } from "@/components/CommandPalette";
import {
  CALENDAR_HOME_ROUTE,
  CALENDAR_PUSH_TAP_HANDLER,
} from "@/lib/calendar-routes";
import { clearIcsExportCache } from "@/lib/event-ics-share";
import { clearSealedLists, openSealedLists } from "@/lib/lists-sealed-store";

/** Calendar pushes are reminders, so the extension only needs the title key, never the session cookie. */
const NOTIFICATION_EXTENSION_SECRETS: NotificationExtensionSecrets = {
  mailAuth: false,
  notificationKey: true,
};

/** A plaintext .ics a killed share sheet left behind and the kept Lists ideas go with the session. */
const CALENDAR_AUTH_LIFECYCLE: AuthLifecycle = {
  onSignedOut: async () => {
    await Promise.all([clearIcsExportCache(), clearSealedLists()]);
  },
};

/** Shown before iOS asks for permission; the reminder's title is decrypted by the notification extension. */
const NOTIFICATION_PRIMER = {
  title: "Event reminders",
  body: "Solace can remind you before an event starts. The notification that passes through Apple doesn't name the event. This iPhone fills in the title itself.",
};

function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <QueryProvider>
        <AuthProvider lifecycle={CALENDAR_AUTH_LIFECYCLE}>
          <PushProvider>
            <ThemeProvider>
              <AppErrorBoundary>
                <AppUpdateProvider>
                  <AppUpdateScreen />
                  <E2eeProvider>
                    <CalendarViewProvider>
                      <NavigationGuard
                        homeRoute={CALENDAR_HOME_ROUTE}
                        prepareSession={async ({ userId, isCancelled }) => {
                          await clearIcsExportCache();
                          if (!isCancelled()) openSealedLists(userId);
                        }}
                        pushTapHandler={CALENDAR_PUSH_TAP_HANDLER}
                        notificationExtensionSecrets={
                          NOTIFICATION_EXTENSION_SECRETS
                        }
                      >
                        <ToastProvider>
                          <SheetProvider>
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
                                  name="calendar"
                                  options={NATIVE_ROOT_NON_GESTURE_SCREEN_OPTIONS}
                                />
                              </Stack>
                              <AuthenticatedChrome>
                                <CommandPalette />
                                <FirstRunPrompts notifications={NOTIFICATION_PRIMER} />
                              </AuthenticatedChrome>
                            </CommandPaletteProvider>
                          </SheetProvider>
                        </ToastProvider>
                      </NavigationGuard>
                    </CalendarViewProvider>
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
