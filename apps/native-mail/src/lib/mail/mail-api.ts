/** Native mail transport: JMAP and the mail token carry the Better Auth session cookie manually since RN fetch does not. */
import { API_BASE_URL } from "@workspace/native-core/lib/constants";
import { getAuthHeaders, mailApiService } from "@workspace/native-core/lib/api";
import { persistRenewedSessionCookie } from "@workspace/native-core/lib/session-cookie";
import { createLogger } from "@workspace/logger";
import { MailServerError, trackUnreachable } from "@workspace/calendar-core";
import {
  createMailAccessTokenManager,
  type MailAccessToken,
} from "@workspace/calendar-client";

export type { MailAccessToken } from "@workspace/calendar-client";

function normalizeBaseUrl(value: string): string {
  return value.replace(/\/+$/, "");
}

const backendBaseUrl = normalizeBaseUrl(API_BASE_URL);
const log = createLogger("native:mail-api");

export class MailApiError extends MailServerError {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "MailApiError";
  }
}

/** `fetch` wrapper that injects the native Better Auth headers for the JMAP transport and the mail token. */
export async function mailFetch(
  input: string,
  init?: RequestInit,
): Promise<Response> {
  const sameOrigin = new URL(input).origin === new URL(backendBaseUrl).origin;
  const headers = new Headers(init?.headers);
  if (sameOrigin) {
    for (const [name, value] of Object.entries(getAuthHeaders()))
      headers.set(name, value);
  } else {
    headers.delete("cookie");
  }
  // repo-rules-allow client-api-boundary: JMAP transport and the mail token endpoint, which need the raw response.
  const request = fetch(input, { ...init, headers, credentials: "omit" });
  const response = await trackUnreachable("mail", request, init?.signal);
  if (sameOrigin) await persistRenewedSessionCookie(response.headers, headers);
  return response;
}

/** The JMAP client turns off encrypt-on-append before an outside send. */
export function disableAppendEncryption() {
  return mailApiService.disableAppendEncryption();
}

type MailTokenResponse = {
  access_token?: string;
  expires_in?: number;
  expires_at?: number;
  error?: string;
  error_description?: string;
  message?: string;
};

async function fetchMailAccessToken(
  mailTokenEndpoint: string,
): Promise<MailAccessToken> {
  const response = await mailFetch(mailTokenEndpoint, { method: "GET" });
  const payload = (await response
    .json()
    .catch(() => null)) as MailTokenResponse | null;

  if (!response.ok || !payload?.access_token) {
    log.warn("Mail API request failed", {
      operation: "token",
      statusCode: response.status,
    });
    throw new MailApiError(
      payload?.error_description ||
        payload?.message ||
        payload?.error ||
        "Could not obtain a mail token from the server.",
      response.status,
    );
  }

  const expiresAtMs =
    typeof payload.expires_at === "number"
      ? payload.expires_at * 1000
      : typeof payload.expires_in === "number"
        ? Date.now() + payload.expires_in * 1000
        : null;

  return { accessToken: payload.access_token, expiresAtMs };
}

export function createServerMailTokenManager(mailTokenEndpoint: string) {
  return createMailAccessTokenManager(() =>
    fetchMailAccessToken(mailTokenEndpoint),
  );
}
