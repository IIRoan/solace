/** Singleton HTTP client + API services; the E2EE provider is upgraded after bootstrap via setE2eeProvider. */
import {
  AccountApiService,
  HttpClient,
  CalendarApiService,
  InviteApiService,
  MailApiService,
  NoopE2eeProvider,
} from "@workspace/calendar-client";
import * as Linking from "expo-linking";
import { encryptionProtocolHeaders } from "@workspace/calendar-core";
import { createLogger } from "@workspace/logger";
import { API_BASE_URL, APP_SCHEME } from "./constants";
import {
  getSessionCookie,
  getSessionCookieAsync,
  persistSessionTokenCookie,
  persistRenewedSessionCookie,
  waitForSessionCookie,
} from "./session-cookie";
import { triggerSessionClear } from "./session-clear";
import { getSessionDataScope } from "./session-data-lifecycle";
import { triggerPasskeyStepUpRequired } from "./passkey-step-up-required";
import { getFallbackSessionToken } from "./session-token-fallback";
import { authClient } from "./auth-client";

const log = createLogger("native:api");

let nativeOrigin: string | undefined;

export function getNativeExpoOrigin() {
  nativeOrigin ??= Linking.createURL("", { scheme: APP_SCHEME });
  return nativeOrigin;
}

export function getAuthHeaders(): Record<string, string> {
  return headersForCookie(getSessionCookie());
}

function headersForCookie(cookie: string): Record<string, string> {
  const expoOrigin = getNativeExpoOrigin();

  return {
    ...encryptionProtocolHeaders(),
    ...(cookie ? { cookie } : {}),
    ...(expoOrigin ? { "expo-origin": expoOrigin } : {}),
    "x-skip-oauth-proxy": "true",
  };
}

export async function getAuthHeadersAsync(): Promise<Record<string, string>> {
  let cookie = await getSessionCookieAsync();
  // Only a signed-in session can be waiting on its cookie write; signed-out requests have none to wait for.
  if (!cookie && getSessionDataScope()) {
    const didFindCookie = await waitForSessionCookie(750, 50);
    if (didFindCookie) {
      cookie = await getSessionCookieAsync();
    }
  }
  return headersForCookie(cookie);
}

let confirmingAuthError = false;

async function confirmExpiredSessionThenClear() {
  if (confirmingAuthError) {
    return;
  }
  confirmingAuthError = true;
  try {
    const fallback = getFallbackSessionToken();
    if (fallback) {
      await persistSessionTokenCookie(fallback, {
        preferSecure: API_BASE_URL.startsWith("https://"),
      });
    }

    let sessionConfirmed = false;
    let getSessionErrored = false;
    try {
      const result = await authClient.getSession({
        query: { disableCookieCache: true },
      });
      if (result?.data?.user) {
        sessionConfirmed = true;
      }
      if (result?.error) getSessionErrored = true;
    } catch {
      getSessionErrored = true;
    }

    // An unreachable session check keeps the local session; only a confirmed 401 signs out.
    if (sessionConfirmed || getSessionErrored) {
      return;
    }

    triggerSessionClear();
  } finally {
    confirmingAuthError = false;
  }
}

export const httpClient = new HttpClient({
  baseURL: API_BASE_URL,
  timeout: 10_000,
  retries: 3,
  retryDelay: 1_000,
  credentials: "omit",
  getHeaders: getAuthHeadersAsync,
  onAuthError: () => {
    void confirmExpiredSessionThenClear().catch((error: unknown) => {
      log.warn("Could not confirm the expired session", {
        errorName: error instanceof Error ? error.name : typeof error,
      });
    });
  },
  onPasskeyStepUpRequired: triggerPasskeyStepUpRequired,
  onResponseHeaders: persistRenewedSessionCookie,
});

export const calendarApiService = new CalendarApiService(
  httpClient,
  new NoopE2eeProvider(),
);

export const accountApiService = new AccountApiService(httpClient);

export const inviteApiService = new InviteApiService(httpClient);

export const mailApiService = new MailApiService(httpClient);
