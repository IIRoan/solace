import { expect, it, jest } from "@jest/globals";
import { createAuthClient } from "better-auth/react";
import { signInWithBridgePasskey } from "../../lib/auth-client";

jest.mock("better-auth/react", () => ({ createAuthClient: jest.fn(() => ({ signIn: { passkey: jest.fn() } })) }));
jest.mock("better-auth/client/plugins", () => ({ oneTimeTokenClient: jest.fn() }));
jest.mock("@better-auth/passkey/client", () => ({ passkeyClient: jest.fn() }));

it("asks for the passkeys of the account the app's hand-off token names", async () => {
  await signInWithBridgePasskey("bridge-token");

  expect(createAuthClient).toHaveBeenLastCalledWith(
    expect.objectContaining({ fetchOptions: { headers: { "X-Solace-Bridge-Token": "bridge-token" } } }),
  );
});
