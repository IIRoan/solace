/** @jest-environment jsdom */

import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { authClient, signInWithBridgePasskey } from "@/lib/auth-client";
import { runNativePasskeyBridgeAction } from "@/lib/native-passkey-bridge-action";

const mockAuthClient = authClient as unknown as {
  $fetch: ReturnType<typeof jest.fn>;
  passkey: { addPasskey: ReturnType<typeof jest.fn> };
  signOut: ReturnType<typeof jest.fn>;
};
const mockPasskeySignIn = signInWithBridgePasskey as unknown as ReturnType<typeof jest.fn>;
const account = { data: { id: "user-1", email: "avery@solace.test" }, error: null };

/** Answers the first hand-off request as a browser nobody is signed in to. */
function ownSession(path: unknown) {
  const asked = mockAuthClient.$fetch.mock.calls.filter(([called]) => called === "/one-time-token/generate");
  return path === "/one-time-token/generate" && asked.length === 1
    ? { data: null, error: { message: "Unauthorized" } }
    : null;
}

describe("runNativePasskeyBridgeAction", () => {
  beforeEach(() => {
    Object.defineProperty(window, "isSecureContext", {
      configurable: true,
      value: true,
    });
    Object.defineProperty(window, "PublicKeyCredential", {
      configurable: true,
      value: function PublicKeyCredential() { },
    });

    mockAuthClient.$fetch = jest.fn();
    mockPasskeySignIn.mockReset();
    mockAuthClient.passkey = { addPasskey: jest.fn() };
    mockAuthClient.signOut = jest.fn(async () => undefined);
  });

  it("returns a cancelled result when the user dismisses the WebAuthn prompt", async () => {
    mockAuthClient.$fetch.mockResolvedValue(account);
    mockPasskeySignIn.mockResolvedValue({
      data: null,
      error: Object.assign(
        new Error("The operation either timed out or was not allowed."),
        { name: "NotAllowedError" },
      ),
    });

    await expect(
      runNativePasskeyBridgeAction({
        mode: "sign-in",
        callbackURL: "solace://calendar",
        bridgeToken: "bridge-token",
        passkeyName: "This device",
        cancelMessage: "Passkey authentication was cancelled.",
        failureMessage: "Unable to finish passkey verification.",
      }),
    ).resolves.toEqual({
      status: "cancelled",
      message: "Passkey authentication was cancelled.",
    });
  });

  it.each([
    ["the hand-off token's own account", "user-1", "redirect"],
    ["another account", "user-2", "error"],
  ])("hands back a session only when the passkey belongs to %s", async (_case, passkeyUser, status) => {
    mockAuthClient.$fetch.mockImplementation(async (path: unknown) =>
      path === "/passkey-bridge/account"
        ? account
        : ownSession(path) ?? { data: { token: "fresh-token" }, error: null },
    );
    mockPasskeySignIn.mockResolvedValue({
      data: { session: {}, user: { id: passkeyUser } },
      error: null,
    });

    const result = await runNativePasskeyBridgeAction({
      mode: "sign-in",
      callbackURL: "solace://calendar",
      bridgeToken: "bridge-token",
      passkeyName: "This device",
      cancelMessage: "Passkey authentication was cancelled.",
      failureMessage: "Unable to finish passkey verification.",
    });

    expect(result.status).toBe(status);
    expect(mockPasskeySignIn).toHaveBeenCalledWith("bridge-token");
    expect(mockAuthClient.$fetch.mock.calls.map(([path]) => path)).toEqual([
      "/one-time-token/generate",
      "/passkey-bridge/account",
      ...(status === "redirect" ? ["/one-time-token/generate"] : []),
    ]);
  });

  it("returns a cancelled result when WebAuthn throws NotAllowedError", async () => {
    mockAuthClient.$fetch.mockResolvedValue(account);
    mockPasskeySignIn.mockRejectedValue(
      Object.assign(
        new Error("The request is not allowed by the user agent or the platform in the current context, possibly because the user denied permission."),
        { name: "NotAllowedError" },
      ),
    );

    await expect(
      runNativePasskeyBridgeAction({
        mode: "sign-in",
        callbackURL: "solace://calendar",
        bridgeToken: "bridge-token",
        passkeyName: "This device",
        cancelMessage: "Passkey authentication was cancelled.",
        failureMessage: "Unable to finish passkey verification.",
      }),
    ).resolves.toEqual({
      status: "cancelled",
      message: "Passkey authentication was cancelled.",
    });
  });

  it("takes the app's step-up in the browser before freshening, and carries on without one", async () => {
    mockAuthClient.$fetch.mockImplementation(async (path: unknown) =>
      path === "/passkey-bridge/complete-step-up"
        ? { data: null, error: { status: 403, message: "Passkey verification required." } }
        : ownSession(path) ?? { data: { token: "back-token" }, error: null },
    );
    mockAuthClient.passkey.addPasskey.mockResolvedValue({ data: {}, error: null });

    const result = await runNativePasskeyBridgeAction({
      mode: "register",
      callbackURL: "solace://calendar",
      bridgeToken: "bridge-token",
      passkeyName: "This device",
      cancelMessage: "Passkey setup was cancelled.",
      failureMessage: "Unable to add a passkey.",
    });

    expect(result).toEqual({
      status: "redirect",
      url: "solace://calendar?oneTimeToken=back-token&passkeyRegistered=1",
    });
    expect(mockAuthClient.signOut).not.toHaveBeenCalled();
    expect(mockAuthClient.$fetch.mock.calls.map(([path]) => path)).toEqual([
      "/one-time-token/generate",
      "/one-time-token/verify",
      "/passkey-bridge/complete-step-up",
      "/passkey-bridge/freshen-session",
      "/one-time-token/generate",
    ]);
  });

  it("leaves no session in the browser when no passkey was made", async () => {
    mockAuthClient.$fetch.mockImplementation(async (path: unknown) => ownSession(path) ?? { data: { ok: true }, error: null });
    mockAuthClient.passkey.addPasskey.mockResolvedValue({
      data: null,
      error: Object.assign(new Error("Not allowed"), { name: "NotAllowedError" }),
    });

    const result = await runNativePasskeyBridgeAction({
      mode: "register",
      callbackURL: "solace://calendar",
      bridgeToken: "bridge-token",
      passkeyName: "This device",
      cancelMessage: "Passkey setup was cancelled.",
      failureMessage: "Unable to add a passkey.",
    });

    expect(result).toEqual({ status: "cancelled", message: "Passkey setup was cancelled." });
    expect(mockAuthClient.signOut).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["was cancelled", { data: null, error: Object.assign(new Error("Not allowed"), { name: "NotAllowedError" }) }, "cancelled"],
    ["was added", { data: {}, error: null }, "redirect"],
  ])("gives a signed-in browser its own session back once the passkey %s", async (_case, registration, status) => {
    let used: unknown;
    const steps: string[] = [];
    mockAuthClient.$fetch.mockImplementation(async (path: unknown, options: unknown) => {
      steps.push(String(path));
      if (path === "/one-time-token/verify") used = (options as { body: { token: string } }).body.token;
      return { data: { token: steps.length === 1 ? "browsers-own" : "back-token" }, error: null };
    });
    mockAuthClient.signOut.mockImplementation(async () => { steps.push("sign-out"); });
    mockAuthClient.passkey.addPasskey.mockResolvedValue(registration);

    const result = await runNativePasskeyBridgeAction({
      mode: "register",
      callbackURL: "solace://settings",
      bridgeToken: "bridge-token",
      passkeyName: "This device",
      cancelMessage: "Passkey setup was cancelled.",
      failureMessage: "Unable to add a passkey.",
    });

    expect(result.status).toBe(status);
    expect(used).toBe("browsers-own");
    expect(steps.slice(-3)).toEqual([
      status === "cancelled" ? "sign-out" : "/one-time-token/generate",
      "/one-time-token/verify",
      "/passkey-bridge/complete-step-up",
    ]);
  });
});
