import * as z from "@workspace/calendar-core/zod";
import { authClient, signInWithBridgePasskey } from "@/lib/auth-client";
import {
  buildNativePasskeyCallbackURL,
  getNativePasskeyBridgeError,
  getPasskeyBridgeFreshenRequest,
  getWebAuthnSupportError,
  isPasskeyAuthCancelled,
  type NativePasskeyBridgeMode,
} from "@/lib/native-passkey-bridge";

export type NativePasskeyBridgeActionInput = {
  mode: NativePasskeyBridgeMode;
  callbackURL: string;
  bridgeToken: string | null;
  passkeyName: string;
  cancelMessage: string;
  failureMessage: string;
};

export type NativePasskeyBridgeActionResult =
  | { status: "redirect"; url: string }
  | { status: "cancelled"; message: string }
  | { status: "error"; message: string };

type AuthClientFetchResult = {
  data: { token?: string } | null;
  error: { message?: string } | null;
};

const bridgeAccountSchema = z.object({ id: z.string(), email: z.string() });

/** The account an app's hand-off token belongs to; asking neither uses the token up nor signs this browser in. */
export async function fetchBridgeAccount(token: string) {
  const { data, error } = (await authClient.$fetch("/passkey-bridge/account", {
    method: "POST",
    body: { token },
    throw: false,
  })) as { data: unknown; error: { message?: string } | null };
  if (!data) {
    throw new Error(error?.message ?? "Unable to start passkey verification.");
  }
  return bridgeAccountSchema.parse(data);
}

/** Hands this browser's new session back to the app that opened the page. */
async function handSessionToApp(
  callbackURL: string,
  outcome: { passkeyRegistered: true } | { passkeyVerified: true },
): Promise<NativePasskeyBridgeActionResult> {
  const { data, error } = (await authClient.$fetch("/one-time-token/generate", {
    method: "GET",
    throw: false,
  })) as AuthClientFetchResult;
  if (!data?.token) {
    return {
      status: "error",
      message: error?.message ?? "Unable to return to the app. Try again.",
    };
  }
  return {
    status: "redirect",
    url: buildNativePasskeyCallbackURL(callbackURL, {
      oneTimeToken: data.token,
      ...outcome,
    }),
  };
}

/** Signs this browser in with a hand-off token, the session's passkey step-up included when it has one. */
async function takeSession(token: string): Promise<AuthClientFetchResult> {
  const session = (await authClient.$fetch("/one-time-token/verify", {
    method: "POST",
    body: { token },
    throw: false,
  })) as AuthClientFetchResult;
  if (session.data) {
    await authClient
      .$fetch("/passkey-bridge/complete-step-up", {
        method: "POST",
        body: {},
        throw: false,
      })
      .catch(() => undefined);
  }
  return session;
}

function resolvePasskeyClientError(
  error: unknown,
  input: Pick<NativePasskeyBridgeActionInput, "cancelMessage" | "failureMessage">,
): NativePasskeyBridgeActionResult {
  if (isPasskeyAuthCancelled(error)) {
    return { status: "cancelled", message: input.cancelMessage };
  }

  return {
    status: "error",
    message: getNativePasskeyBridgeError(error, input.failureMessage),
  };
}

function getBrowserWebAuthnSupportError() {
  return getWebAuthnSupportError({
    isSecureContext: window.isSecureContext,
    origin: window.location.origin,
    PublicKeyCredential: window.PublicKeyCredential,
  });
}

export async function runNativePasskeyBridgeAction(
  input: NativePasskeyBridgeActionInput,
): Promise<NativePasskeyBridgeActionResult> {
  const webAuthnSupportError = getBrowserWebAuthnSupportError();
  if (webAuthnSupportError) {
    return { status: "error", message: webAuthnSupportError };
  }

  // Android opens this page in the user's own browser, which gets back the session it had.
  const ownSession = (await authClient
    .$fetch("/one-time-token/generate", { method: "GET", throw: false })
    .catch(() => null)) as AuthClientFetchResult | null;
  const result = await runBridge(input);
  if (ownSession?.data?.token) {
    await takeSession(ownSession.data.token).catch(() => undefined);
  }
  return result;
}

async function runBridge(
  input: NativePasskeyBridgeActionInput,
): Promise<NativePasskeyBridgeActionResult> {
  try {
    if (input.mode === "register") {
      if (!input.bridgeToken) {
        return {
          status: "error",
          message:
            "This passkey setup request is missing a session handoff token.",
        };
      }

      // The app's passkey step-up comes along, so adding another passkey passes.
      const bridgeSession = await takeSession(input.bridgeToken);

      if (!bridgeSession.data) {
        return {
          status: "error",
          message:
            bridgeSession.error?.message ?? "Unable to start passkey setup.",
        };
      }

      const freshenRequest = getPasskeyBridgeFreshenRequest("register");
      if (!freshenRequest) {
        return {
          status: "error",
          message: "Unable to start passkey setup.",
        };
      }

      const freshenedSession = (await authClient.$fetch(freshenRequest.path, {
        method: freshenRequest.method,
        body: {},
        throw: false,
      })) as AuthClientFetchResult;

      if (!freshenedSession.data) {
        return {
          status: "error",
          message:
            freshenedSession.error?.message ??
            "Unable to start passkey setup.",
        };
      }

      const registration = await authClient.passkey
        .addPasskey({
          name: input.passkeyName,
          authenticatorAttachment: "platform",
        })
        .catch((error: unknown) => ({ error }));

      if (registration.error) {
        // Only the app's own session is left when no passkey was made.
        await authClient.signOut().catch(() => undefined);
        return resolvePasskeyClientError(registration.error, input);
      }

      return handSessionToApp(input.callbackURL, { passkeyRegistered: true });
    }

    if (!input.bridgeToken) {
      return {
        status: "error",
        message:
          "Sign in with email and password in the app first, then verify your passkey.",
      };
    }

    const bridgeAccount = await fetchBridgeAccount(input.bridgeToken);
    const signInResult = await signInWithBridgePasskey(input.bridgeToken);

    if (signInResult.error) {
      return resolvePasskeyClientError(signInResult.error, input);
    }

    // A hand-off token for one account must never come back as a session for whoever owns the passkey.
    if (signInResult.data.user.id !== bridgeAccount.id) {
      return { status: "error", message: input.failureMessage };
    }

    return handSessionToApp(input.callbackURL, { passkeyVerified: true });
  } catch (caughtError) {
    return resolvePasskeyClientError(caughtError, input);
  }
}
