import { createAuthClient } from "better-auth/react";
import { expoClient, storageAdapter } from "@better-auth/expo/client";
import { passkeyClient } from "@better-auth/passkey/client";
import {
  createAuthKeyFetch,
  type PasswordEnvelopeRequest,
} from "@workspace/calendar-client";
import { createE2eeModule } from "@workspace/e2ee";
import { COOKIE_STORE_KEY } from "./auth-storage-keys";
import { API_BASE_URL, APP_SCHEME, AUTH_STORAGE_PREFIX } from "./constants";
import { createNativeCryptoProvider } from "./native-crypto-provider";
import { authSecureStore } from "./secure-store-chunked";

/** Resolved per call, so a build without native crypto fails the sign-in instead of the app start. */
async function deriveAuthKey(password: string, email: string): Promise<string> {
  const crypto = createNativeCryptoProvider();
  return createE2eeModule(crypto).deriveAuthKey(password, email);
}

/** Native Better Auth client; expo/client gives secure cookie storage and deep links, passkeyClient keeps Expo web working. */
const baseAuthClient = createAuthClient({
  baseURL: API_BASE_URL,
  basePath: "/api/auth",
  fetchOptions: { customFetchImpl: createAuthKeyFetch(deriveAuthKey) },
  plugins: [
    expoClient({
      scheme: APP_SCHEME,
      storagePrefix: AUTH_STORAGE_PREFIX,
      // Raw store — Better Auth's expo adapter already chunks oversized values.
      storage: authSecureStore,
    }),
    passkeyClient(),
  ],
});

/** Read the existing secure cache before timing network validation, independently of the library's asynchronous hydration. */
export async function readAuthSessionCache(): Promise<unknown> {
  try {
    const stored = await storageAdapter(authSecureStore).getItemAsync(`${AUTH_STORAGE_PREFIX}_session_data`);
    return stored ? JSON.parse(stored) : null;
  } catch {
    return null;
  }
}

/** Clear both copies through Better Auth's shared storage queue so late writes cannot revive a signed-out session. */
export async function clearAuthSessionCache(): Promise<void> {
  const session = baseAuthClient.$store.atoms.session;
  if (session) session.set({ ...session.get(), data: null, error: null, isPending: false });
  const storage = storageAdapter(authSecureStore);
  await Promise.all([
    storage.setItemAsync(COOKIE_STORE_KEY, "{}"),
    storage.setItemAsync(`${AUTH_STORAGE_PREFIX}_session_data`, "{}"),
  ]);
}

// Better Auth types the body without `email`, which salts both auth keys, the envelope the API stores with the new password, or the push token of the device that stays signed in.
export const authClient = baseAuthClient as typeof baseAuthClient & {
  changePassword: (opts: {
    currentPassword: string;
    newPassword: string;
    email: string;
    passwordEnvelope: PasswordEnvelopeRequest;
    revokeOtherSessions?: boolean;
    pushToken?: string;
  }) => Promise<{ data: unknown; error: { message?: string } | null }>;
};
