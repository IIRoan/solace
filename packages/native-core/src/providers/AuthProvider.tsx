import React, {
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { AppState, Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import {
  AUTH_SESSION_LIFETIME_SECONDS,
  AUTH_SESSION_REFRESH_INTERVAL_SECONDS,
  getSignInErrorMessage,
} from "@workspace/calendar-core";
import { DEVICE_ONLY } from "@workspace/native-core/lib/secure-store-chunked";
import { authClient, clearAuthSessionCache, readAuthSessionCache } from "@workspace/native-core/lib/auth-client";
import { parseCachedAuthSession } from "@workspace/native-core/lib/cached-auth-session";
import { getAuthCapabilities } from "@workspace/native-core/lib/auth-capabilities";
import {
  API_BASE_URL,
  SECURE_STORE_KEYS,
} from "@workspace/native-core/lib/constants";
import { calendarApiService, getAuthHeaders } from "@workspace/native-core/lib/api";
import {
  deleteStoredPasskey,
  getDefaultPasskeyName,
} from "@workspace/native-core/lib/passkey-auth";
import {
  isPasskeyBridgeOriginSecure,
  registerBrowserPasskey,
  resolvePasskeyBridgeBaseUrl,
  signInWithBrowserPasskey,
} from "@workspace/native-core/lib/passkey-browser-bridge";
import {
  ensureSessionTokenCookie,
  getSessionCookie,
  healAuthCookieJar,
  rememberSessionTokenFromJar,
  readSessionTokenFromJar,
  persistRenewedSessionCookie,
  waitForSessionCookie,
} from "@workspace/native-core/lib/session-cookie";
import {
  getFallbackSessionToken,
  setFallbackSessionToken,
} from "@workspace/native-core/lib/session-token-fallback";
import { registerClearSession } from "@workspace/native-core/lib/session-clear";
import { registerPasskeyStepUpRequired } from "@workspace/native-core/lib/passkey-step-up-required";
import { unregisterNativePushDevice } from "@workspace/native-core/lib/push-notifications";
import {
  finishReinstall,
  isReinstalled,
} from "@workspace/native-core/lib/keychain-install";
import { clearNotificationExtensionSecrets } from "@workspace/native-core/lib/notification-extension-store";
import {
  clearRecoverableStoredDevice,
  recoverableStoredDeviceId,
} from "@workspace/native-core/lib/native-e2ee-provider";
import "@workspace/native-core/lib/search/title-index-store";
import {
  activateSessionData,
  closeSessionData,
  captureSessionDataScope,
  suspendSessionData,
} from "@workspace/native-core/lib/session-data-lifecycle";
import { createLogger } from "@workspace/logger";

import { queryClient } from "./QueryProvider";

const sessionDataLog = createLogger("session-data");

const AUTH_SESSION_CHECK_TIMEOUT_MS = 3_000;
const AUTH_STATUS_RETRY_DELAYS_MS = [0, 150, 400] as const;

type AuthStatusPayload = {
  authenticated: boolean;
  hasPasskeys: boolean;
  requiresPasskeyStepUp: boolean;
};

/** Guards the auth-status payload before it flips sign-in state. */
function isAuthStatusPayload(value: unknown): value is AuthStatusPayload {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.authenticated === "boolean" &&
    typeof record.hasPasskeys === "boolean" &&
    typeof record.requiresPasskeyStepUp === "boolean"
  );
}

interface User {
  id: string;
  name: string;
  email: string;
  image?: string | null;
}

interface Session {
  token: string;
  userId: string;
  expiresAt: Date;
}

export type AuthMethod = "email-password" | "passkey" | "unknown";

interface AuthState {
  user: User | null;
  session: Session | null;
  requiresPasskeyStepUp: boolean;
  lastAuthMethod: AuthMethod;
  /** The account created on this device that was not yet offered a recovery kit; outlives the app being closed. */
  newAccountId: string | null;
}

type AuthAction =
  | { type: "loaded"; user: User; session: Session }
  | { type: "cleared" }
  | { type: "method"; method: AuthMethod }
  | { type: "hints-reset" }
  | { type: "step-up"; required: boolean }
  | { type: "new-account"; userId: string | null };

const SIGNED_OUT: AuthState = {
  user: null,
  session: null,
  requiresPasskeyStepUp: false,
  lastAuthMethod: "unknown",
  newAccountId: null,
};

function initialAuthState(): AuthState {
  try {
    return {
      ...SIGNED_OUT,
      newAccountId: SecureStore.getItem(SECURE_STORE_KEYS.NEW_ACCOUNT_USER_ID),
    };
  } catch {
    // The keychain can be locked when iOS launches the app in the background.
    return SIGNED_OUT;
  }
}

/** Without storage the offer lasts until the app closes, and the kit stays available in Settings. */
function storeNewAccount(userId: string | null): void {
  void (userId
    ? SecureStore.setItemAsync(
        SECURE_STORE_KEYS.NEW_ACCOUNT_USER_ID,
        userId,
        DEVICE_ONLY,
      )
    : SecureStore.deleteItemAsync(SECURE_STORE_KEYS.NEW_ACCOUNT_USER_ID)
  ).catch(() => undefined);
}

/** Renewals return a new user object; keeping the old one stops effects keyed on it from restarting startup. */
function isSameUser(current: User | null, next: User): current is User {
  return (
    current?.id === next.id &&
    current.name === next.name &&
    current.email === next.email &&
    (current.image ?? null) === (next.image ?? null)
  );
}

function authReducer(state: AuthState, action: AuthAction): AuthState {
  switch (action.type) {
    case "loaded":
      return {
        ...state,
        user: isSameUser(state.user, action.user) ? state.user : action.user,
        session: action.session,
      };
    case "cleared":
      return { ...SIGNED_OUT, newAccountId: state.newAccountId };
    case "method":
      return { ...state, lastAuthMethod: action.method };
    case "hints-reset":
      return { ...state, lastAuthMethod: "unknown", requiresPasskeyStepUp: false };
    case "step-up":
      return { ...state, requiresPasskeyStepUp: action.required };
    case "new-account":
      return { ...state, newAccountId: action.userId };
  }
}

/** App-specific hooks into the shared auth flow; both apps run the same sign-in code. */
export interface AuthLifecycle {
  /** Wipes app data when the session ends: before clearing on sign-out, and after clearing when the server ended it. */
  onSignedOut?: () => Promise<void>;
}
type SignInResult = { requiresPasskeyStepUp: boolean };

/** A device row is useless once sign-out deletes its key, and deleting it needs the session sign-out ends. */
async function deleteRecoverableDeviceRow(headers: Record<string, string>): Promise<void> {
  const deviceId = await recoverableStoredDeviceId();
  if (deviceId) {
    await calendarApiService.deleteE2eeDevice(deviceId, headers);
  }
}

/** The device key opens the account key and the search index holds decrypted text, so both go with the session in both apps. */
async function wipeSessionData(
  lifecycle: AuthLifecycle | undefined,
): Promise<void> {
  const results = await Promise.allSettled([
    clearRecoverableStoredDevice(),
    Promise.resolve().then(() => lifecycle?.onSignedOut?.()),
  ]);
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") {
    sessionDataLog.warn("Some local session cleanup needs a retry");
    throw failure.reason;
  }
}

export interface AuthContextValue {
  /** The currently authenticated user, or null. */
  user: User | null;
  /** The active session, or null. */
  session: Session | null;
  /** True while the initial session check is in progress. */
  isLoading: boolean;
  /** Convenience flag — true when user and session are present. */
  isAuthenticated: boolean;
  /** True when the user must complete a registered passkey challenge. */
  requiresPasskeyStepUp: boolean;
  /** The auth method used for the current session when known. */
  lastAuthMethod: AuthMethod;
  /** Sign in with email and password. */
  signIn: (email: string, password: string) => Promise<SignInResult>;
  /** Create a new account. */
  signUp: (name: string, email: string, password: string) => Promise<void>;
  /** True from sign-up on this device until its first-run prompt is closed or the person signs out. */
  isNewAccount: boolean;
  finishNewAccount: () => void;
  /** Sign out and clear the session; a notice is shown on the sign-in screen until the next sign-in. */
  signOut: (notice?: string) => Promise<void>;
  /** Why the last session ended, when the app ended it. */
  signInNotice: string | null;
  /** Authenticate using platform biometrics (passkey). */
  signInWithPasskey: () => Promise<void>;
  /** Verify a registered passkey after email/password sign-in. */
  completePasskeyStepUp: () => Promise<void>;
  /** Register a passkey for the current account. */
  registerPasskey: () => Promise<void>;
  /** Delete a passkey from the current account. */
  deletePasskey: (id: string) => Promise<void>;
  /** Read the pending email/password sign-in password without clearing it. */
  peekPendingAuthPassword: () => string | null;
  /** Retrieve and clear the pending email/password sign-in password. */
  consumePendingAuthPassword: () => string | null;
  /** Clear any pending email/password sign-in password. */
  clearPendingAuthPassword: () => void;
  /** Re-read the signed-in user from the server, bypassing the session cookie cache. */
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({
  children,
  lifecycle,
}: {
  children: React.ReactNode;
  lifecycle?: AuthLifecycle;
}): React.ReactNode {
  const lifecycleRef = useRef(lifecycle);
  useLayoutEffect(() => {
    lifecycleRef.current = lifecycle;
  }, [lifecycle]);
  const [
    { user, session, requiresPasskeyStepUp, lastAuthMethod, newAccountId },
    dispatch,
  ] = useReducer(authReducer, undefined, initialAuthState);
  const isNewAccount = user !== null && user.id === newAccountId;
  const [isLoading, setIsLoading] = useState(true);
  const [signInNotice, setSignInNotice] = useState<string | null>(null);
  const pendingAuthPasswordRef = useRef<string | null>(null);
  const sessionLoadIdRef = useRef(0);
  /** Until the app has its passkey-verified session, the one it uses lacks the step-up a first passkey asks for. */
  const isAddingPasskeyRef = useRef(false);
  const hasLiveSessionRef = useRef(false);
  const authCapabilities = useMemo(() => {
    const passkeyBridgeBaseUrl = resolvePasskeyBridgeBaseUrl();

    return getAuthCapabilities({
      platformOs: Platform.OS,
      hasPublicKeyCredential:
        typeof globalThis.PublicKeyCredential === "function",
      hasSecurePasskeyBridgeOrigin:
        isPasskeyBridgeOriginSecure(passkeyBridgeBaseUrl),
    });
  }, []);

  const fetchAuthStatus = useCallback(async () => {
    const controller = new AbortController();
    const timeoutId = setTimeout(
      () => controller.abort(),
      AUTH_SESSION_CHECK_TIMEOUT_MS,
    );
    let response: Response;
    const requestHeaders = new Headers(getAuthHeaders());

    try {
      // repo-rules-allow client-api-boundary: auth-status ping kept off the shared HttpClient so a 401 during the post-sign-in cookie race cannot fire onAuthError session clearing.
      response = await fetch(`${API_BASE_URL}/api/account/auth-status`, {
        credentials: "omit",
        headers: requestHeaders,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }

    await persistRenewedSessionCookie(response.headers, requestHeaders);
    const payload: unknown = response.ok ? await response.json() : null;
    if (!isAuthStatusPayload(payload)) {
      throw new Error("Unable to load authentication status.");
    }
    return payload;
  }, []);

  const applySessionData = useCallback((data: unknown) => {
    const typedData = data as
      | {
          user?: User;
          session?: Session;
          token?: string;
        }
      | undefined;

    if (!typedData?.user) return false;

    const token =
      typedData.session?.token?.trim() || typedData.token?.trim() || "";
    if (token && !getFallbackSessionToken()) {
      setFallbackSessionToken(token);
    }

    if (typedData.session) {
      activateSessionData(typedData.user.id);
      hasLiveSessionRef.current = true;
      dispatch({
        type: "loaded",
        user: typedData.user,
        session: typedData.session,
      });
      return true;
    }

    if (!token) return false;

    activateSessionData(typedData.user.id);
    hasLiveSessionRef.current = true;
    dispatch({
      type: "loaded",
      user: typedData.user,
      session: {
        token,
        userId: typedData.user.id,
        expiresAt: new Date(Date.now() + AUTH_SESSION_LIFETIME_SECONDS * 1000),
      },
    });
    return true;
  }, []);

  const restoreCachedSession = useCallback(
    (storedSession: unknown) => {
      const cookie = getSessionCookie();
      const cached: unknown = authClient.$store.atoms.session?.get().data;
      return applySessionData(
        parseCachedAuthSession(cached, cookie) ??
          parseCachedAuthSession(storedSession, cookie),
      );
    },
    [applySessionData],
  );

  const clearPendingAuthPassword = useCallback(() => {
    pendingAuthPasswordRef.current = null;
  }, []);

  const peekPendingAuthPassword = useCallback(() => {
    return pendingAuthPasswordRef.current;
  }, []);

  const consumePendingAuthPassword = useCallback(() => {
    const pendingPassword = pendingAuthPasswordRef.current;
    pendingAuthPasswordRef.current = null;
    return pendingPassword;
  }, []);

  const resetAuthMethodHints = useCallback(() => {
    pendingAuthPasswordRef.current = null;
    dispatch({ type: "hints-reset" });
  }, []);

  const setEmailPasswordAuthHints = useCallback((password: string) => {
    pendingAuthPasswordRef.current = password;
    dispatch({ type: "method", method: "email-password" });
  }, []);

  const setProviderAuthHints = useCallback((method: "passkey") => {
    pendingAuthPasswordRef.current = null;
    dispatch({ type: "method", method });
  }, []);

  const finalizeAuthenticatedSession = useCallback(
    async (data: unknown, errorPrefix: string) => {
      const authToken =
        typeof (data as { token?: unknown } | undefined)?.token === "string"
          ? (data as { token: string }).token
          : null;

      // Persist the cookie before flipping React auth state — otherwise E2EE bootstrap fires API calls without a Cookie header and 401 clears us.
      if (authToken) {
        await ensureSessionTokenCookie(authToken, {
          preferSecure: API_BASE_URL.startsWith("https://"),
        });
      }

      if (
        typeof data === "object" && data !== null &&
        "session" in data && data.session && applySessionData(data)
      ) {
        return;
      }

      await waitForSessionCookie();
      // Expo persists the complete restart cache when get-session finishes, before the workspace can be closed.
      const sessionResult = await authClient.getSession({
        query: { disableCookieCache: true },
        fetchOptions: { timeout: AUTH_SESSION_CHECK_TIMEOUT_MS },
      }).catch(() => null);
      const expectedUserId = (data as { user?: { id?: unknown } } | null | undefined)?.user?.id;
      if (
        (typeof expectedUserId !== "string" || sessionResult?.data?.user.id === expectedUserId) &&
        applySessionData(sessionResult?.data)
      ) return;
      if (applySessionData(data)) return;

      if (authToken) {
        await ensureSessionTokenCookie(authToken, {
          preferSecure: API_BASE_URL.startsWith("https://"),
        });
        const recovered = await authClient.getSession({
          query: { disableCookieCache: true },
        });
        if (applySessionData(recovered?.data)) return;
      }

      throw new Error(
        `${errorPrefix} succeeded, but session setup did not complete. Please try again.`,
      );
    },
    [applySessionData],
  );

  const syncPasskeyStepUpAfterAuth = useCallback(async () => {
    try {
      const authStatus = await fetchAuthStatus();
      const requiresStepUp =
        authStatus.authenticated && authStatus.requiresPasskeyStepUp;
      dispatch({ type: "step-up", required: requiresStepUp });
      return requiresStepUp;
    } catch {
      // Password/passkey authentication already succeeded. The status request is only a follow-up for step-up UI and must not undo the new session.
      dispatch({ type: "step-up", required: false });
      return false;
    }
  }, [fetchAuthStatus]);

  const waitForPasskeyStepUpToClear = useCallback(async () => {
    for (const delayMs of AUTH_STATUS_RETRY_DELAYS_MS) {
      if (delayMs > 0) {
        // oxlint-disable-next-line react-doctor/async-await-in-loop -- each retry waits for the previous status, with backoff.
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }

      try {
        const authStatus = await fetchAuthStatus();
        const requiresStepUp =
          authStatus.authenticated && authStatus.requiresPasskeyStepUp;
        if (!requiresStepUp) {
          dispatch({ type: "step-up", required: false });
          return;
        }
      } catch {
        // Retry while cookie persistence catches up.
      }
    }

    dispatch({ type: "step-up", required: false });
  }, [fetchAuthStatus]);

  const rememberNewAccount = useCallback((id: string | null) => {
    storeNewAccount(id);
    dispatch({ type: "new-account", userId: id });
  }, []);

  const clearSession = useCallback((closeStorage = false) => {
    let storageClosed: Promise<void> | undefined;
    if (closeStorage) {
      storageClosed = closeSessionData().catch(() =>
        sessionDataLog.warn("Local session data cleanup needs a retry"),
      );
    } else {
      suspendSessionData();
    }
    sessionLoadIdRef.current += 1;
    hasLiveSessionRef.current = false;
    setFallbackSessionToken(null);
    pendingAuthPasswordRef.current = null;
    dispatch({ type: "cleared" });
    // The cache holds decrypted events, mail and the search corpus, so none of it outlives the session.
    queryClient.clear();
    return storageClosed;
  }, []);

  // A session the server ended (revoked, expired, 401/403) gets the sign-out wipe; a network failure keeps the device's data.
  const endSession = useCallback(async (): Promise<boolean> => {
    const results = await Promise.allSettled([
      clearSession(true),
      clearAuthSessionCache(),
      wipeSessionData(lifecycleRef.current),
    ]);
    return results.every((result) => result.status === "fulfilled");
  }, [clearSession]);

  // Register the end-session callback so the HTTP layer can terminate sessions on 401/403 without a React hook.
  useEffect(() => {
    registerClearSession(endSession);
    return () => {
      registerClearSession(() => {});
    };
  }, [endSession]);

  useEffect(() => {
    registerPasskeyStepUpRequired(() => {
      if (isAddingPasskeyRef.current) return;
      dispatch({ type: "step-up", required: true });
    });
    return () => {
      registerPasskeyStepUpRequired(() => {});
    };
  }, []);

  const completePasskeyStepUp = useCallback(async () => {
    sessionLoadIdRef.current += 1;
    if (!authCapabilities.supportsPasskeys) {
      throw new Error(
        authCapabilities.passkeyMessage ??
          "Passkey verification failed. Please try again.",
      );
    }

    if (authCapabilities.passkeyMode === "web") {
      const result = await authClient.signIn.passkey();

      if (result.error) {
        throw new Error(
          typeof result.error.message === "string"
            ? result.error.message
            : "Passkey verification failed. Please try again.",
        );
      }

      await waitForPasskeyStepUpToClear();
      return;
    }

    if (authCapabilities.passkeyMode === "browser-bridge") {
      await signInWithBrowserPasskey(authClient);
      await waitForPasskeyStepUpToClear();
      return;
    }

    throw new Error("Passkey verification failed. Please try again.");
  }, [authCapabilities, waitForPasskeyStepUpToClear]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      setSignInNotice(null);
      setEmailPasswordAuthHints(password);
      sessionLoadIdRef.current += 1;
      let authData: unknown;
      let result: Awaited<ReturnType<typeof authClient.signIn.email>> | undefined;
      let previousSessionCookie: string | null | undefined;
      try {
        await healAuthCookieJar();
        previousSessionCookie = await readSessionTokenFromJar();
        result = await authClient.signIn.email({ email, password });
      } catch (error) {
        if (previousSessionCookie === undefined) {
          resetAuthMethodHints();
          throw error;
        }
        let recoveredSession: Awaited<
          ReturnType<typeof authClient.getSession>
        > | null = null;
        let recoveredSessionCookie: string | null = null;
        try {
          recoveredSession = await authClient.getSession({
            query: { disableCookieCache: true },
          });
          recoveredSessionCookie = await readSessionTokenFromJar();
        } catch {
          // Preserve the original sign-in error below.
        }

        const requestedEmail = email.trim().toLowerCase();
        const recoveredEmail = recoveredSession?.data?.user.email
          ?.trim()
          .toLowerCase();
        if (
          !recoveredSession?.data || recoveredEmail !== requestedEmail ||
          !recoveredSessionCookie || recoveredSessionCookie === previousSessionCookie
        ) {
          resetAuthMethodHints();
          throw error;
        }

        authData = recoveredSession.data;
      }

      if (result?.error) {
        resetAuthMethodHints();
        throw new Error(getSignInErrorMessage(result.error));
      }
      if (result) authData = result.data;

      const earlyToken =
        typeof (authData as { token?: unknown } | undefined)?.token === "string"
          ? (authData as { token: string }).token
          : typeof (authData as { session?: { token?: unknown } } | undefined)
                ?.session?.token === "string"
            ? (authData as { session: { token: string } }).session.token
            : null;

      await waitForSessionCookie();
      const fromJar = await rememberSessionTokenFromJar();
      if (!fromJar && earlyToken) {
        await ensureSessionTokenCookie(earlyToken, {
          preferSecure: API_BASE_URL.startsWith("https://"),
        });
      }
      const requiresStepUp = await syncPasskeyStepUpAfterAuth();
      if (requiresStepUp) {
        if (!authCapabilities.supportsPasskeys) {
          await finalizeAuthenticatedSession(authData, "Sign-in");
          return { requiresPasskeyStepUp: true };
        }

        await completePasskeyStepUp();
      }

      await finalizeAuthenticatedSession(authData, "Sign-in");
      return { requiresPasskeyStepUp: false };
    },
    [
      authCapabilities.supportsPasskeys,
      completePasskeyStepUp,
      finalizeAuthenticatedSession,
      resetAuthMethodHints,
      setEmailPasswordAuthHints,
      syncPasskeyStepUpAfterAuth,
    ],
  );

  const signUp = useCallback(
    async (name: string, email: string, password: string) => {
      setSignInNotice(null);
      sessionLoadIdRef.current += 1;
      setEmailPasswordAuthHints(password);
      const result = await authClient.signUp.email({
        name,
        email,
        password,
      });

      if (result.error) {
        resetAuthMethodHints();
        throw new Error(
          result.error.message ?? "Sign-up failed. Please try again.",
        );
      }

      // Remembered before the session is set up, so signing in after a failed setup still offers the kit.
      rememberNewAccount(result.data.user.id);
      try {
        await finalizeAuthenticatedSession(result.data, "Sign-up");
        dispatch({ type: "step-up", required: false });
      } catch (error) {
        resetAuthMethodHints();
        throw error;
      }
    },
    [
      finalizeAuthenticatedSession,
      rememberNewAccount,
      resetAuthMethodHints,
      setEmailPasswordAuthHints,
    ],
  );

  const finishNewAccount = useCallback(
    () => rememberNewAccount(null),
    [rememberNewAccount],
  );

  const signOut = useCallback(
    async (notice?: string) => {
      const logoutScope = captureSessionDataScope();
      const storageCleanup = closeSessionData();
      const cleanupResult = storageCleanup.catch(() =>
        sessionDataLog.warn("Local session data cleanup needs a retry"),
      );
      const localCleanup = Promise.allSettled([
        cleanupResult,
        Promise.resolve().then(() => lifecycleRef.current?.onSignedOut?.()),
      ]);
      sessionLoadIdRef.current += 1;
      hasLiveSessionRef.current = false;
      // Capture before clearing the fallback so logout requests still authenticate when the jar is empty.
      const logoutHeaders = getAuthHeaders();
      setFallbackSessionToken(null);
      const cacheCleared = clearAuthSessionCache().catch(() => undefined);
      const leave = async () => {
        const cleanup = await Promise.allSettled([
          Promise.resolve().then(() => unregisterNativePushDevice(logoutHeaders, logoutScope)).catch(() => undefined),
          deleteRecoverableDeviceRow(logoutHeaders).catch(() => undefined),
          clearNotificationExtensionSecrets(),
        ]);
        await authClient
          .signOut(
            logoutHeaders.cookie
              ? { fetchOptions: { headers: { cookie: logoutHeaders.cookie } } }
              : undefined,
          )
          // Best-effort — local state is cleared regardless.
          .catch(() => undefined);
        const failure = cleanup.find((result) => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      };
      // A failing cleanup step still ends the session, so the app is never left signed in without its keys.
      await leave().finally(async () => {
        const results = [
          ...(await Promise.allSettled([
            cacheCleared,
            clearRecoverableStoredDevice(),
          ])),
          ...(await localCleanup),
        ];
        clearSession(false);
        // A notice means the app ended the session, so the account is still offered its kit at the next sign-in.
        if (!notice) rememberNewAccount(null);
        setSignInNotice(notice ?? null);
        const failure = results.find((result) => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      });
    },
    [clearSession, rememberNewAccount],
  );

  useEffect(() => {
    let ignore = false;
    const controller = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const loadId = ++sessionLoadIdRef.current;
    const isStale = () => ignore || loadId !== sessionLoadIdRef.current;
    let storedSession: unknown = null;

    async function loadSession() {
      try {
        if (isReinstalled()) {
          if (await endSession()) await finishReinstall();
          return;
        }
        // Heal the cookie jar before network validation while reading the independent session cache.
        [storedSession] = await Promise.all([readAuthSessionCache(), healAuthCookieJar()]);
        if (isStale()) return;

        const result = await Promise.race([
          authClient.getSession({
            query: { disableCookieCache: true },
            fetchOptions: {
              signal: controller.signal,
              onSuccess() {
                if (controller.signal.aborted || isStale()) {
                  throw new Error("Session changed while loading.");
                }
              },
            },
          }),
          new Promise<never>((_resolve, reject) => {
            timeoutId = setTimeout(() => {
              controller.abort();
              reject(new Error("Session check timed out."));
            }, AUTH_SESSION_CHECK_TIMEOUT_MS);
          }),
        ]);
        clearTimeout(timeoutId);
        if (isStale()) return;

        if (applySessionData(result?.data)) {
          try {
            const authStatus = await fetchAuthStatus();
            if (isStale()) return;
            if (authStatus.authenticated) {
              dispatch({
                type: "step-up",
                required: authStatus.requiresPasskeyStepUp,
              });
            }
          } catch {
            // Keep a session that Better Auth just validated.
          }
        } else if (!isStale() && !hasLiveSessionRef.current) {
          const status = result?.error?.status;
          if (status === 0 || (typeof status === "number" && status >= 500)) {
            if (!restoreCachedSession(storedSession)) clearSession();
          } else if (!result?.error || status === 401 || status === 403) {
            endSession();
          } else {
            clearSession();
          }
        }
      } catch {
        if (!isStale() && !hasLiveSessionRef.current) {
          if (!restoreCachedSession(storedSession)) clearSession();
        }
      } finally {
        storedSession = null;
        clearTimeout(timeoutId);
        if (!ignore) setIsLoading(false);
      }
    }

    void loadSession();
    return () => {
      ignore = true;
      controller.abort();
      clearTimeout(timeoutId);
    };
  }, [applySessionData, clearSession, endSession, fetchAuthStatus, restoreCachedSession]);

  const userId = user?.id ?? null;
  useEffect(() => {
    if (!userId || isLoading) return;
    let cancelled = false;
    let inflight = false;
    async function refresh() {
      if (
        inflight || cancelled || isAddingPasskeyRef.current || !hasLiveSessionRef.current ||
        AppState.currentState !== "active"
      ) return;
      inflight = true;
      const loadId = sessionLoadIdRef.current;
      try {
        const result = await authClient.getSession({
          query: { disableCookieCache: true },
          fetchOptions: {
            onSuccess() {
              if (
                cancelled || loadId !== sessionLoadIdRef.current ||
                !hasLiveSessionRef.current
              ) {
                throw new Error("Session changed while renewing.");
              }
            },
          },
        });
        if (cancelled || loadId !== sessionLoadIdRef.current || result?.error) return;
        if (result?.data?.user.id === userId) applySessionData(result.data);
        else if (!result?.data) endSession();
      } catch {
        // A network failure does not invalidate the existing session.
      } finally {
        inflight = false;
      }
    }
    const timer = setInterval(() => {
      void refresh();
    }, AUTH_SESSION_REFRESH_INTERVAL_SECONDS * 1000);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    return () => {
      cancelled = true;
      clearInterval(timer);
      subscription.remove();
    };
  }, [userId, isLoading, applySessionData, endSession]);

  const signInWithPasskey = useCallback(async () => {
    sessionLoadIdRef.current += 1;
    if (!authCapabilities.supportsPasskeys) {
      throw new Error(
        authCapabilities.passkeyMessage ??
          "Passkey sign-in failed. Please try again.",
      );
    }

    if (authCapabilities.passkeyMode === "web") {
      setProviderAuthHints("passkey");
      const result = await authClient.signIn.passkey();

      if (result.error) {
        throw new Error(
          typeof result.error.message === "string"
            ? result.error.message
            : "Passkey sign-in failed. Please try again.",
        );
      }

      try {
        await finalizeAuthenticatedSession(result.data, "Passkey sign-in");
        await syncPasskeyStepUpAfterAuth();
      } catch (error) {
        resetAuthMethodHints();
        throw error;
      }
      return;
    }

    if (authCapabilities.passkeyMode === "browser-bridge") {
      setProviderAuthHints("passkey");
      const result = await signInWithBrowserPasskey(authClient);

      try {
        await finalizeAuthenticatedSession(result, "Passkey sign-in");
        await syncPasskeyStepUpAfterAuth();
      } catch (error) {
        resetAuthMethodHints();
        throw error;
      }
      return;
    }

    throw new Error("Passkey sign-in failed. Please try again.");
  }, [
    authCapabilities,
    finalizeAuthenticatedSession,
    resetAuthMethodHints,
    setProviderAuthHints,
    syncPasskeyStepUpAfterAuth,
  ]);

  const registerPasskey = useCallback(async () => {
    if (!authCapabilities.supportsPasskeys) {
      throw new Error(
        authCapabilities.passkeyMessage ?? "Unable to finish passkey setup.",
      );
    }

    if (authCapabilities.passkeyMode === "web") {
      const result = await authClient.passkey.addPasskey({
        name: getDefaultPasskeyName(Platform.OS),
        authenticatorAttachment: "platform",
      });

      if (result.error) {
        throw new Error(
          typeof result.error.message === "string"
            ? result.error.message
            : "Unable to finish passkey setup.",
        );
      }

      return;
    }

    if (authCapabilities.passkeyMode === "browser-bridge") {
      const replacedToken = session?.token;
      isAddingPasskeyRef.current = true;
      try {
        const account = await registerBrowserPasskey(
          authClient,
          getDefaultPasskeyName(Platform.OS),
        );
        // A session check still under way asked about the session replaced here.
        sessionLoadIdRef.current += 1;
        await finalizeAuthenticatedSession(account, "Passkey setup");
      } finally {
        isAddingPasskeyRef.current = false;
      }
      if (replacedToken) {
        await authClient
          .revokeSession({ token: replacedToken })
          .catch(() => undefined);
      }
      return;
    }

    throw new Error("Unable to finish passkey setup.");
  }, [authCapabilities, finalizeAuthenticatedSession, session?.token]);

  const deletePasskey = useCallback(async (id: string) => {
    await deleteStoredPasskey(authClient, id);
  }, []);

  const refreshUser = useCallback(async () => {
    const result = await authClient.getSession({
      query: { disableCookieCache: true },
    });
    applySessionData(result?.data);
  }, [applySessionData]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      session,
      isLoading,
      isAuthenticated: !!user && !!session && !requiresPasskeyStepUp,
      requiresPasskeyStepUp,
      lastAuthMethod,
      signIn,
      signUp,
      isNewAccount,
      finishNewAccount,
      signOut,
      signInNotice,
      signInWithPasskey,
      completePasskeyStepUp,
      registerPasskey,
      deletePasskey,
      consumePendingAuthPassword,
      peekPendingAuthPassword,
      clearPendingAuthPassword,
      refreshUser,
    }),
    [
      user,
      session,
      isLoading,
      requiresPasskeyStepUp,
      lastAuthMethod,
      signIn,
      signUp,
      isNewAccount,
      finishNewAccount,
      signOut,
      signInNotice,
      signInWithPasskey,
      completePasskeyStepUp,
      registerPasskey,
      deletePasskey,
      consumePendingAuthPassword,
      peekPendingAuthPassword,
      clearPendingAuthPassword,
      refreshUser,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = use(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
