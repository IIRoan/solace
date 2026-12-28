import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import { Alert, View } from "react-native";
import { useRouter, useSegments } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { createLogger } from "@workspace/logger";
import {
  upgradeStoredEncryption,
} from "@workspace/calendar-client";
import { UntrustedMailDomainError } from "@workspace/calendar-core";
import {
  SIGN_IN_TO_UNLOCK_NOTICE,
  UNLOCK_FAILED_NOTICE,
  KEY_RECOVERY_NOTICE,
} from "@workspace/calendar-core/product-info";
import { useAppUpdate } from "./AppUpdateProvider";
import { useAuth } from "./AuthProvider";
import { useE2ee } from "./E2eeProvider";
import { PushNotificationNavigation } from "./PushNotificationNavigation";
import { WorkspaceLoadingScreen } from "@workspace/native-core/components/WorkspaceLoadingScreen";
import { calendarApiService } from "@workspace/native-core/lib/api";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import {
  getAuthRedirectPath,
  shouldRenderAuthenticatedChrome,
} from "@workspace/native-core/lib/auth-routing";
import { API_BASE_URL } from "@workspace/native-core/lib/constants";
import { hideLaunchSplash } from "@workspace/native-core/lib/launch-splash";
import { resetPreSessionQueries } from "@workspace/native-core/lib/session-query-reset";
import { restoreWithTimeout } from "@workspace/native-core/lib/session-restore";
import {
  useNotificationExtensionSync,
  type NotificationExtensionSecrets,
} from "@workspace/native-core/hooks/use-notification-extension-sync";
import {
  STARTUP_CRYPTO_INITIAL_PHASE,
  retrySessionStartup,
  type AuthenticatedSessionInput,
} from "@workspace/native-core/lib/startup-crypto";
import {
  captureSessionDataScope,
  isSessionDataScopeCurrent,
} from "@workspace/native-core/lib/session-data-lifecycle";
import type { PushTapHandler } from "@workspace/native-core/lib/push-notifications";

const log = createLogger("native:navigation-guard");
/** A start that hangs offers its way out this soon, long before its requests give up. */
const SLOW_STARTUP_MS = 10_000;
const SLOW_STARTUP_NOTICE = "This is taking longer than usual…";

export interface NavigationGuardProps {
  children: ReactNode;
  /** The app's signed-in landing route. */
  homeRoute: string;
  /** App-specific startup after the E2EE session is ready (mailbox unlock). */
  prepareSession?: (input: AuthenticatedSessionInput) => Promise<void>;
  /** Seeds the cache from an encrypted on-device copy; resolving true skips the loading screen while startup runs behind the app. */
  restoreSession?: (
    input: Pick<
      AuthenticatedSessionInput,
      "queryClient" | "userId" | "isCancelled"
    >,
  ) => Promise<boolean>;
  pushTapHandler: PushTapHandler;
  notificationExtensionSecrets: NotificationExtensionSecrets;
}

interface StartupState {
  /** Signed-in user this startup belongs to; a different user resets it during render. */
  userId: string | null;
  isPreparing: boolean;
  /** An attempt is running now, not waiting for the next retry. */
  isAttempting: boolean;
  /** Set by the first failure or a slow start and kept through retries, so the way out of the loading screen stays put. */
  offersWayOut: boolean;
  /** An attempt has failed, so starting one now can help; a first attempt that is only slow keeps running. */
  hasFailed: boolean;
  /** Sign-out was confirmed and is still telling the server. */
  isSigningOut: boolean;
  message: string;
  restored: boolean | null;
}

type StartupAction =
  | { type: "reset"; userId: string | null }
  | { type: "started" }
  | { type: "restored"; userId: string; restored: boolean }
  | { type: "phase"; message: string }
  | { type: "failed"; message: string }
  | { type: "slow" }
  | { type: "signing-out" }
  | { type: "finished" };

function initialStartup(userId: string | null): StartupState {
  return {
    userId,
    isPreparing: false,
    isAttempting: false,
    offersWayOut: false,
    hasFailed: false,
    isSigningOut: false,
    message: STARTUP_CRYPTO_INITIAL_PHASE,
    restored: null,
  };
}

function startupReducer(
  state: StartupState,
  action: StartupAction,
): StartupState {
  switch (action.type) {
    case "reset":
      return initialStartup(action.userId);
    case "started":
      return {
        ...state,
        isPreparing: true,
        isAttempting: true,
        // A retry keeps saying what it waits for, so the text neither flickers nor is read out again each time.
        message: state.offersWayOut
          ? state.message
          : STARTUP_CRYPTO_INITIAL_PHASE,
      };
    case "restored":
      return action.userId === state.userId
        ? { ...state, restored: action.restored }
        : state;
    case "phase":
      return { ...state, message: action.message };
    case "failed":
      return {
        ...state,
        isAttempting: false,
        offersWayOut: true,
        hasFailed: true,
        message: action.message,
      };
    case "slow":
      return state.hasFailed
        ? state
        : { ...state, offersWayOut: true, message: SLOW_STARTUP_NOTICE };
    case "signing-out":
      return { ...state, isSigningOut: true };
    case "finished":
      return {
        ...state,
        isPreparing: false,
        isAttempting: false,
        offersWayOut: false,
        hasFailed: false,
      };
  }
}

const WorkspaceReadyContext = createContext(false);

/** True once the signed-in workspace has started up, so nothing opens over or under the loading screen. */
export function useWorkspaceReady(): boolean {
  return use(WorkspaceReadyContext);
}

function WorkspaceContent({
  blocked,
  children,
}: {
  blocked: boolean;
  children: ReactNode;
}) {
  return (
    <View
      style={{ flex: 1 }}
      accessibilityElementsHidden={blocked}
      importantForAccessibility={blocked ? "no-hide-descendants" : "auto"}
      pointerEvents={blocked ? "none" : "auto"}
    >
      {children}
    </View>
  );
}

/** The loading screen, which offers to try again or sign out once a start has failed or takes long. */
function StartupScreen({
  active,
  startup,
  dispatch,
  onRetry,
  signOut,
}: {
  active: boolean;
  startup: StartupState;
  dispatch: (action: StartupAction) => void;
  onRetry: () => void;
  signOut: () => Promise<void>;
}) {
  const { phase, restart } = useAppUpdate();

  useEffect(() => {
    if (!active) return;
    const slow = setTimeout(() => dispatch({ type: "slow" }), SLOW_STARTUP_MS);
    return () => clearTimeout(slow);
  }, [active, dispatch, startup.userId]);

  const confirmSignOut = () => {
    Alert.alert(
      "Sign out?",
      "You need a connection to sign in again on this device.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Sign Out",
          style: "destructive",
          // The session ends even when a cleanup step fails.
          onPress: () => {
            dispatch({ type: "signing-out" });
            signOut().catch(() => undefined);
          },
        },
      ],
    );
  };

  return (
    <WorkspaceLoadingScreen
      active={active}
      message={startup.isSigningOut ? "Signing out…" : startup.message}
      recovery={
        startup.offersWayOut
          ? {
              canRetry: startup.hasFailed,
              retrying: startup.isAttempting || phase === "restarting",
              signingOut: startup.isSigningOut,
              // A version that cannot start any more may only need the update that is waiting.
              onRetry: phase === "ready" ? () => restart() : onRetry,
              onSignOut: confirmSignOut,
            }
          : null
      }
    />
  );
}

/** Shared auth gate: redirects by session state and blocks the UI while E2EE and app startup run. */
export function NavigationGuard({
  children,
  homeRoute,
  prepareSession,
  restoreSession,
  pushTapHandler,
  notificationExtensionSecrets,
}: NavigationGuardProps) {
  const { isAuthenticated, isLoading, user, signOut } = useAuth();
  const { isReady: isE2eeReady, bootstrap, clearSession, provider } = useE2ee();
  useNotificationExtensionSync(notificationExtensionSecrets);
  const queryClient = useQueryClient();
  const segments = useSegments();
  const { replace } = useRouter();
  // An inline preparation callback can change identity without a new session.
  const prepareCurrentSession = useEffectEvent((input: AuthenticatedSessionInput) =>
    prepareSession?.(input),
  );
  const sessionUserId = isAuthenticated && user ? user.id : null;
  const [startup, dispatchStartup] = useReducer(
    startupReducer,
    sessionUserId,
    initialStartup,
  );
  if (startup.userId !== sessionUserId) {
    dispatchStartup({ type: "reset", userId: sessionUserId });
  }
  const isRestorePending =
    Boolean(restoreSession) &&
    sessionUserId !== null &&
    startup.restored === null;
  const isRestored = startup.restored === true;
  const retryStartupRef = useRef<(() => void) | null>(null);

  // The splash covers the short restore so neither the loading screen nor an empty inbox flashes first.
  useEffect(() => {
    if (isLoading || isRestorePending) return;
    hideLaunchSplash();
  }, [isLoading, isRestorePending]);

  useEffect(() => {
    const redirectPath = getAuthRedirectPath({
      isAuthenticated,
      isLoading,
      segments,
      homeRoute,
    });
    if (!redirectPath) return;

    const timeoutId = setTimeout(() => {
      replace(redirectPath as never);
    }, 0);

    return () => {
      clearTimeout(timeoutId);
    };
  }, [homeRoute, isAuthenticated, isLoading, segments, replace]);

  useEffect(() => {
    calendarApiService.setE2eeProvider(provider);

    if (!isAuthenticated || !user) {
      clearSession();
      return;
    }

    let cancelled = false;
    // Sign-out closes the session's data before it ends the session, and startup must not touch the device's keys after that.
    const sessionScope = captureSessionDataScope(user.id);
    const isCancelled = () =>
      cancelled || !isSessionDataScopeCurrent(sessionScope);
    let restoreAttempted = false;
    let encryptionReady = false;
    let restoreRetired = false;

    const initializeSession = async () => {
      if (isCancelled()) return;
      dispatchStartup({ type: "started" });
      if (restoreSession && !restoreAttempted) {
        restoreAttempted = true;
        // Live preparation or a lock's sign-out owns the vault lock and caches from then on, so a snapshot must never land after that.
        const restore = restoreWithTimeout(
          (isRestoreCancelled) =>
            restoreSession({
              queryClient,
              userId: user.id,
              isCancelled: isRestoreCancelled,
            }),
          () => isCancelled() || restoreRetired,
        );
        const restored = await restore.inTime;
        if (isCancelled()) return;
        dispatchStartup({ type: "restored", userId: user.id, restored });
        if (!restored) {
          void restore.settled
            .then((late) => {
              if (late && !isCancelled() && !restoreRetired) {
                dispatchStartup({
                  type: "restored",
                  userId: user.id,
                  restored: true,
                });
              }
            })
            .catch(() => undefined);
        }
      }

      if (!encryptionReady) {
        const lock = await bootstrap(user.id, API_BASE_URL, user.email);
        if (isCancelled()) return;
        // An authoritative lock ends the session; an unavailable API keeps the password for the next attempt.
        if (lock) {
          restoreRetired = true;
          await signOut(
            lock === "recovery-needed"
              ? KEY_RECOVERY_NOTICE
              : lock === "cannot-open"
                ? UNLOCK_FAILED_NOTICE
                : SIGN_IN_TO_UNLOCK_NOTICE,
          );
          return;
        }
        encryptionReady = true;
      }

      restoreRetired = true;
      await prepareCurrentSession({
        queryClient,
        userId: user.id,
        email: user.email,
        displayName: user.name,
        onPhaseChange: (phase) => {
          if (!isCancelled()) {
            dispatchStartup({ type: "phase", message: phase });
          }
        },
        isCancelled,
      });

      if (isCancelled()) return;

      // repo-rules-allow async-promise-handling: resetPreSessionQueries is Promise.all of resetQueries, which never rejects.
      void resetPreSessionQueries(queryClient);

      // Silent on failure; the next launch retries the seed and the sealing.
      void calendarApiService
        .ensureDefaultCalendars()
        .then(async (seeded) => {
          if (seeded && !isCancelled()) {
            await queryClient.invalidateQueries({
              queryKey: QUERY_KEYS.calendars(),
            });
          }
        })
        .catch(() => undefined);
      // What the server reports is still stored in an older form is re-sealed now; anything that fails waits for the next launch.
      void upgradeStoredEncryption(calendarApiService)
        .then(async (settingsSealed) => {
          if (settingsSealed && !isCancelled()) {
            await queryClient.invalidateQueries({
              queryKey: QUERY_KEYS.settings(),
            });
          }
        })
        .catch(() => undefined);
      void calendarApiService
        .adoptDeviceTimezone()
        .then(async (adopted) => {
          if (adopted && !isCancelled()) {
            await queryClient.invalidateQueries({
              queryKey: QUERY_KEYS.settings(),
            });
          }
        })
        .catch(() => undefined);
      dispatchStartup({ type: "finished" });
    };

    const { stop, retryNow } = retrySessionStartup(initializeSession, (error) => {
      log.warn("Session startup failed", {
        errorName: error instanceof Error ? error.name : typeof error,
      });
      dispatchStartup({
        type: "failed",
        message:
          error instanceof UntrustedMailDomainError
            ? error.message
            : "Waiting to reconnect…",
      });
    });

    retryStartupRef.current = retryNow;

    return () => {
      cancelled = true;
      retryStartupRef.current = null;
      stop();
    };
  }, [
    isAuthenticated,
    user,
    bootstrap,
    clearSession,
    provider,
    queryClient,
    restoreSession,
    signOut,
  ]);

  const isStartupRunning = !isE2eeReady || startup.isPreparing;
  // Cover the still-mounted navigator so sign-in stays put during passkey and the home screen never flashes underneath.
  const isPreparingWorkspace =
    isAuthenticated &&
    !isLoading &&
    !isRestorePending &&
    !isRestored &&
    isStartupRunning;
  // Push taps can open content that needs decryption, so they still wait for the real startup.
  const isPushNavigationReady =
    isAuthenticated && !isLoading && !isStartupRunning;

  return (
    <View
      style={{ flex: 1 }}
      testID={isPushNavigationReady ? "workspace-ready" : "workspace-preparing"}
    >
      <WorkspaceContent blocked={isPreparingWorkspace}>
        <WorkspaceReadyContext.Provider value={isPushNavigationReady}>
          {children}
        </WorkspaceReadyContext.Provider>
      </WorkspaceContent>
      <PushNotificationNavigation
        navigationReady={isPushNavigationReady}
        handler={pushTapHandler}
      />
      <StartupScreen
        active={isPreparingWorkspace}
        startup={startup}
        dispatch={dispatchStartup}
        onRetry={() => retryStartupRef.current?.()}
        signOut={signOut}
      />
    </View>
  );
}

/** Renders app chrome (command palette) only on signed-in app routes. */
export function AuthenticatedChrome({ children }: { children: ReactNode }) {
  const { isAuthenticated, isLoading } = useAuth();
  const segments = useSegments();
  const showChrome = shouldRenderAuthenticatedChrome({
    isAuthenticated,
    isLoading,
    segments,
  });

  if (!showChrome) {
    return null;
  }

  return <>{children}</>;
}
