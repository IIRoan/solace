import { createAuthClient } from "better-auth/react";
import { passkeyClient } from "@better-auth/passkey/client";
import { oneTimeTokenClient } from "better-auth/client/plugins";
import type { PasswordEnvelopeRequest } from "@workspace/calendar-client";
import { createAuthKeyFetch } from "@workspace/calendar-client/auth-key-fetch";
import { getApiBaseUrl } from "./api-url";
import { AUTH_SESSION_REFRESH_INTERVAL_SECONDS } from "@workspace/calendar-core/auth-session";

/** Loaded on first sign-in so public pages reading the session ship no encryption code. */
async function deriveAuthKey(password: string, email: string) {
  const { deriveAuthKey: derive } = await import("./e2ee-crypto");
  return derive(password, email);
}

const baseAuthClient = createAuthClient({
  baseURL: getApiBaseUrl(),
  basePath: "/api/auth",
  sessionOptions: { refetchInterval: AUTH_SESSION_REFRESH_INTERVAL_SECONDS },
  fetchOptions: { customFetchImpl: createAuthKeyFetch(deriveAuthKey) },
  plugins: [passkeyClient(), oneTimeTokenClient()],
});

export const authClient = baseAuthClient as typeof baseAuthClient & {
  /** The email salts both auth keys, so the API can refuse a key derived for another address. */
  changePassword: (opts: {
    currentPassword: string;
    newPassword: string;
    email: string;
    revokeOtherSessions?: boolean;
    /** Stored with the new password in one transaction, so the two never diverge. */
    passwordEnvelope: PasswordEnvelopeRequest;
  }) => Promise<{ data: unknown; error: { message?: string } | null }>;
};

export const signIn = baseAuthClient.signIn;
export const signOut = baseAuthClient.signOut;
export const signUp = baseAuthClient.signUp;
export const useSession = baseAuthClient.useSession;
