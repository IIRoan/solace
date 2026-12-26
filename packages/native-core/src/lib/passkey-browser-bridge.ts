import * as Linking from "expo-linking";
import { createLogger } from "@workspace/logger";
import type { PasskeyRouteClient } from "./passkey-auth";
import { AUTH_SIGN_IN_ROUTE, SETTINGS_ROUTE } from "./auth-routing";
import {
  getSessionCookie,
  persistRenewedSessionCookie,
  rememberSessionTokenFromJar,
} from "./session-cookie";
import { API_BASE_URL, APP_BASE_URL } from "./constants";

export type BrowserPasskeyMode = "sign-in" | "register";

interface BrowserAuthSessionResult {
  type: string;
  url?: string | null;
}

interface BrowserPasskeySubscription {
  remove: () => void;
}

interface BrowserPasskeyDependencies {
  appBaseUrl: string;
  createCallbackUrl: (path: string) => string;
  openAuthSessionAsync: (
    startUrl: string,
    callbackUrl: string,
  ) => Promise<BrowserAuthSessionResult>;
  addUrlListener: (
    listener: (url: string) => void,
  ) => BrowserPasskeySubscription;
}

const PASSKEY_BRIDGE_PATH = "/passkey/native";
const PASSKEY_TOKEN_QUERY_PARAM = "oneTimeToken";
const PASSKEY_REGISTERED_QUERY_PARAM = "passkeyRegistered";
const PASSKEY_ERROR_QUERY_PARAM = "error";
const PASSKEY_BRIDGE_ACCOUNT_PATH = "/passkey-bridge/account";
const PASSKEY_BRIDGE_COMPLETE_STEP_UP_PATH = "/passkey-bridge/complete-step-up";
const PASSKEY_BRIDGE_FRESHEN_PATH = "/passkey-bridge/freshen-session";
const AUTH_SESSION_CALLBACK_GRACE_MS = 1500;
const log = createLogger("native:passkey-bridge");
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function isPasskeyBridgeOriginSecure(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || LOOPBACK_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

function getInsecurePasskeyBridgeMessage(appBaseUrl: string): string {
  return `Passkeys require an HTTPS app URL (or localhost). The current browser bridge URL is ${appBaseUrl}. Set EXPO_PUBLIC_APP_URL to an https:// tunnel or hosted frontend.`;
}

export function resolvePasskeyBridgeBaseUrl(
  apiBaseUrl = API_BASE_URL,
  explicitAppBaseUrl = APP_BASE_URL,
): string {
  if (explicitAppBaseUrl) {
    return normalizeBaseUrl(explicitAppBaseUrl);
  }

  const apiUrl = new URL(apiBaseUrl);
  const appUrl = new URL(apiUrl.origin);

  if (apiUrl.port === "4001") {
    appUrl.port = "4000";
  }

  return normalizeBaseUrl(appUrl.toString());
}

export function buildPasskeyBridgeUrl(options: {
  appBaseUrl: string;
  mode: BrowserPasskeyMode;
  callbackUrl: string;
  bridgeToken?: string;
  passkeyName?: string;
}): string {
  const url = new URL(
    `${normalizeBaseUrl(options.appBaseUrl)}${PASSKEY_BRIDGE_PATH}`,
  );

  url.searchParams.set("mode", options.mode);
  url.searchParams.set("callbackURL", options.callbackUrl);

  if (options.bridgeToken) {
    url.searchParams.set("bridgeToken", options.bridgeToken);
  }

  if (options.passkeyName) {
    url.searchParams.set("passkeyName", options.passkeyName);
  }

  return url.toString();
}

export function parsePasskeyBridgeCallback(urlString: string): {
  oneTimeToken: string | null;
  passkeyRegistered: boolean;
  error: string | null;
} {
  const url = new URL(urlString);

  return {
    oneTimeToken: url.searchParams.get(PASSKEY_TOKEN_QUERY_PARAM),
    passkeyRegistered:
      url.searchParams.get(PASSKEY_REGISTERED_QUERY_PARAM) === "1",
    error: url.searchParams.get(PASSKEY_ERROR_QUERY_PARAM),
  };
}

/** Resolves to the account whose new passkey-verified session replaced the app's own. */
async function runBrowserPasskey(
  client: PasskeyRouteClient,
  request: { mode: BrowserPasskeyMode; route: string; subject: string; passkeyName?: string },
  dependencies: BrowserPasskeyDependencies,
): Promise<unknown> {
  const { mode, route, subject, passkeyName } = request;
  if (!isPasskeyBridgeOriginSecure(dependencies.appBaseUrl)) {
    log.error("Refusing insecure passkey bridge", { mode });
    throw new Error(getInsecurePasskeyBridgeMessage(dependencies.appBaseUrl));
  }

  const bridgeToken = await generateOneTimeToken(
    client,
    `Unable to start ${subject.toLowerCase()}.`,
  );
  const accountId = await bridgeAccountId(client, bridgeToken);
  const callbackUrl = dependencies.createCallbackUrl(route);
  const startUrl = buildPasskeyBridgeUrl({
    appBaseUrl: dependencies.appBaseUrl,
    mode,
    callbackUrl,
    bridgeToken,
    passkeyName,
  });

  log.info("Starting browser passkey bridge", { mode });

  const resultUrl = await resolveAuthSessionCallback(
    { startUrl, callbackUrl, cancelMessage: `${subject} was cancelled.` },
    dependencies,
  );
  const parsed = parsePasskeyBridgeCallback(resultUrl);

  log.info("Received browser passkey callback", {
    mode,
    hasOneTimeToken: Boolean(parsed.oneTimeToken),
    hasError: Boolean(parsed.error),
  });

  if (parsed.error) {
    log.error("Browser passkey bridge returned error", { mode });
    throw new Error(parsed.error);
  }

  if (!parsed.oneTimeToken || (mode === "register" && !parsed.passkeyRegistered)) {
    throw new Error(`${subject} did not finish correctly. Please try again.`);
  }

  const session = await takeBrowserSession(client, parsed.oneTimeToken, accountId);
  log.ok("Browser passkey bridge completed", { mode });
  return session;
}

export function signInWithBrowserPasskey(
  client: PasskeyRouteClient,
  dependencies = getDefaultDependencies(),
): Promise<unknown> {
  return runBrowserPasskey(
    client,
    { mode: "sign-in", route: AUTH_SIGN_IN_ROUTE, subject: "Passkey verification" },
    dependencies,
  );
}

export function registerBrowserPasskey(
  client: PasskeyRouteClient,
  passkeyName: string,
  dependencies = getDefaultDependencies(),
): Promise<unknown> {
  return runBrowserPasskey(
    client,
    { mode: "register", route: SETTINGS_ROUTE, subject: "Passkey setup", passkeyName },
    dependencies,
  );
}

function getDefaultDependencies(): BrowserPasskeyDependencies {
  return {
    appBaseUrl: resolvePasskeyBridgeBaseUrl(),
    createCallbackUrl: (path: string) => Linking.createURL(path),
    addUrlListener: (listener: (url: string) => void) =>
      Linking.addEventListener("url", (event) => {
        listener(event.url);
      }),
    openAuthSessionAsync: async (startUrl: string, callbackUrl: string) => {
      const Browser = await import("expo-web-browser");
      // Only iOS has this; Android opens the user's own browser, so the app never keeps the browser's session.
      return Browser.openAuthSessionAsync(startUrl, callbackUrl, {
        preferEphemeralSession: true,
      });
    },
  };
}

async function resolveAuthSessionCallback(
  options: {
    startUrl: string;
    callbackUrl: string;
    cancelMessage: string;
  },
  dependencies: BrowserPasskeyDependencies,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let subscription: BrowserPasskeySubscription | null = null;
    let cancelTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (!settled) {
        settled = true;
      }
      if (cancelTimer) {
        clearTimeout(cancelTimer);
        cancelTimer = null;
      }
      subscription?.remove();
      subscription = null;
    };

    subscription = dependencies.addUrlListener((url) => {
      log.debug("Observed linking callback event");

      if (!matchesAuthCallbackUrl(url, options.callbackUrl)) {
        log.debug("Ignoring unrelated linking callback event");
        return;
      }

      cleanup();
      resolve(url);
    });

    void dependencies
      .openAuthSessionAsync(options.startUrl, options.callbackUrl)
      .then((result) => {
        if (settled) {
          return;
        }

        log.info("Auth session finished", {
          type: result.type,
        });

        if (
          result.url &&
          matchesAuthCallbackUrl(result.url, options.callbackUrl)
        ) {
          cleanup();
          resolve(result.url);
          return;
        }

        log.warn(
          "Auth session ended before callback arrived; waiting for grace period",
          {
            graceMs: AUTH_SESSION_CALLBACK_GRACE_MS,
            type: result.type,
          },
        );

        cancelTimer = setTimeout(() => {
          if (settled) {
            return;
          }

          cleanup();
          reject(new Error(options.cancelMessage));
        }, AUTH_SESSION_CALLBACK_GRACE_MS);
      })
      .catch((error: unknown) => {
        if (settled) {
          return;
        }

        log.error("Auth session failed", {
          errorName: error instanceof Error ? error.name : typeof error,
        });
        cleanup();
        reject(error);
      });
  });
}

async function generateOneTimeToken(
  client: PasskeyRouteClient,
  failureMessage: string,
): Promise<string> {
  log.debug("Generating browser passkey bridge token");
  const result = await client.$fetch<{ token: string }>(
    "/one-time-token/generate",
    {
      method: "GET",
      throw: false,
    },
  );

  if (!result.data?.token) {
    log.error("Failed to generate browser passkey bridge token");
    throw new Error(failureMessage);
  }

  log.debug("Generated browser passkey bridge token");
  return result.data.token;
}

async function completePasskeyStepUpCookie(
  client: PasskeyRouteClient,
): Promise<void> {
  log.debug("Completing native passkey step-up cookie");
  const requestHeaders = new Headers({ cookie: getSessionCookie() });
  const result = await client.$fetch(PASSKEY_BRIDGE_COMPLETE_STEP_UP_PATH, {
    method: "POST",
    body: {},
    throw: false,
    onSuccess: ({ response }: { response: Response }) =>
      persistRenewedSessionCookie(response.headers, requestHeaders),
  });

  if (!result.data) {
    log.error("Failed to complete native passkey step-up");
    throw new Error(
      result.error?.message ?? "Unable to finish passkey verification.",
    );
  }
}

/** The account a hand-off token belongs to; asking does not use the token up. */
async function bridgeAccountId(
  client: PasskeyRouteClient,
  token: string,
): Promise<string> {
  const result = await client.$fetch<{ id: string }>(
    PASSKEY_BRIDGE_ACCOUNT_PATH,
    { method: "POST", body: { token }, throw: false },
  );
  if (!result.data?.id) {
    throw new Error(
      result.error?.message ?? "Unable to finish passkey verification.",
    );
  }
  return result.data.id;
}

/** Gives the app a passkey-verified session of its own and ends the browser's; resolves to the account it is for. */
async function takeBrowserSession(
  client: PasskeyRouteClient,
  oneTimeToken: string,
  accountId: string,
): Promise<{ user: { id: string } }> {
  if ((await bridgeAccountId(client, oneTimeToken)) !== accountId) {
    log.error("Refusing a browser session of another account");
    throw new Error("Passkey verification belongs to another account.");
  }
  const browserToken = await verifyOneTimeToken(client, oneTimeToken);
  await completePasskeyStepUpCookie(client);
  const own = await client.$fetch(PASSKEY_BRIDGE_FRESHEN_PATH, {
    method: "POST",
    body: {},
    throw: false,
  });
  if (!own.data) {
    throw new Error(
      own.error?.message ?? "Unable to finish passkey verification.",
    );
  }
  await rememberSessionTokenFromJar();
  await client
    .$fetch("/revoke-session", {
      method: "POST",
      body: { token: browserToken },
      throw: false,
    })
    .catch(() => undefined);
  return { user: { id: accountId } };
}

/** Resolves to the token of the session it signs in with. */
async function verifyOneTimeToken(
  client: PasskeyRouteClient,
  token: string,
): Promise<string> {
  log.debug("Verifying browser passkey one-time token");
  const result = await client.$fetch<{ session: { token: string } }>(
    "/one-time-token/verify",
    {
      method: "POST",
      body: { token },
      throw: false,
    },
  );

  if (!result.data) {
    log.error("Failed to verify browser passkey one-time token");
    throw new Error(
      result.error?.message ?? "Unable to finish passkey verification.",
    );
  }

  log.debug("Verified browser passkey one-time token");
  return result.data.session.token;
}

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

function matchesAuthCallbackUrl(url: string, callbackUrl: string): boolean {
  return stripQueryAndHash(url) === stripQueryAndHash(callbackUrl);
}

function stripQueryAndHash(url: string): string {
  const queryIndex = url.indexOf("?");
  const hashIndex = url.indexOf("#");
  const endIndex =
    queryIndex === -1
      ? hashIndex
      : hashIndex === -1
        ? queryIndex
        : Math.min(queryIndex, hashIndex);

  return endIndex === -1 ? url : url.slice(0, endIndex);
}
