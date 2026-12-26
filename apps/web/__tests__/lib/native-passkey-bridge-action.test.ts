/** @jest-environment jsdom */

import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { authClient } from "@/lib/auth-client";
import { runNativePasskeyBridgeAction } from "@/lib/native-passkey-bridge-action";

const mockAuthClient = authClient as unknown as {
  $fetch: ReturnType<typeof jest.fn>;
  signIn: { passkey: ReturnType<typeof jest.fn> };
  passkey: { addPasskey: ReturnType<typeof jest.fn> };
  signOut: ReturnType<typeof jest.fn>;
};
const account = { data: { id: "user-1", email: "avery@solace.test" }, error: null };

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
    mockAuthClient.signIn = { passkey: jest.fn() };
    mockAuthClient.passkey = { addPasskey: jest.fn() };
    mockAuthClient.signOut = jest.fn(async () => undefined);
  });

  it("returns a cancelled result when the user dismisses the WebAuthn prompt", async () => {
    mockAuthClient.$fetch.mockResolvedValue(account);
    mockAuthClient.signIn.passkey.mockResolvedValue({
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
        : { data: { token: "fresh-token" }, error: null },
    );
    mockAuthClient.signIn.passkey.mockResolvedValue({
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
    expect(mockAuthClient.$fetch.mock.calls.map(([path]) => path)).toEqual([
      "/passkey-bridge/account",
      ...(status === "redirect" ? ["/one-time-token/generate"] : []),
    ]);
  });

  it("returns a cancelled result when WebAuthn throws NotAllowedError", async () => {
    mockAuthClient.$fetch.mockResolvedValue(account);
    mockAuthClient.signIn.passkey.mockRejectedValue(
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
        : { data: { token: "back-token" }, error: null },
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
      "/one-time-token/verify",
      "/passkey-bridge/complete-step-up",
      "/passkey-bridge/freshen-session",
      "/one-time-token/generate",
    ]);
  });

  it("leaves no session in the browser when no passkey was made", async () => {
    mockAuthClient.$fetch.mockResolvedValue({ data: { ok: true }, error: null });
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
});
