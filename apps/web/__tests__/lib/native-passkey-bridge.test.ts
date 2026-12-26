import { describe, expect, it } from "@jest/globals";
import {
  buildNativePasskeyCallbackURL,
  getNativePasskeyBridgeCopy,
  getNativePasskeyBridgeError,
  getNativePasskeyBridgeMode,
  getWebAuthnSupportError,
  isPasskeyAuthCancelled,
  isValidNativePasskeyCallbackURL,
  readNativePasskeyBridgeParams,
} from "@/lib/native-passkey-bridge";

describe("native passkey bridge helpers", () => {
  it("recognizes supported native callback schemes", () => {
    expect(isValidNativePasskeyCallbackURL("solace://calendar")).toBe(true);
    expect(isValidNativePasskeyCallbackURL("solace-dev://calendar")).toBe(true);
    expect(isValidNativePasskeyCallbackURL("solace-mail://mail")).toBe(true);
    expect(isValidNativePasskeyCallbackURL("exp+solace://calendar")).toBe(true);
    expect(isValidNativePasskeyCallbackURL("https://app.example.com")).toBe(
      false,
    );
    expect(isValidNativePasskeyCallbackURL("javascript:alert(1)")).toBe(false);
    expect(isValidNativePasskeyCallbackURL(null)).toBe(false);
  });

  it("refuses schemes another app could use to send the sign-in token elsewhere", () => {
    for (const url of [
      "ms-word:ofe|u|https://evil.example/x",
      "intent://evil.example#Intent;scheme=https;end",
      "evil-app://callback",
      "exp://evil.example:8081/--/calendar",
    ]) {
      expect(isValidNativePasskeyCallbackURL(url)).toBe(false);
    }
  });

  it("accepts Expo Go callbacks only in local development", () => {
    const expoGo = "exp://192.168.1.1:8081/--/calendar";
    expect(isValidNativePasskeyCallbackURL(expoGo, true)).toBe(true);
    expect(
      isValidNativePasskeyCallbackURL("exps://192.168.1.1:8081/--/calendar", true),
    ).toBe(true);
    expect(isValidNativePasskeyCallbackURL(expoGo, false)).toBe(false);
  });

  it("defaults bridge mode to sign-in", () => {
    expect(getNativePasskeyBridgeMode(null)).toBe("sign-in");
    expect(getNativePasskeyBridgeMode("register")).toBe("register");
  });

  it("reads register mode from search params instead of defaulting to sign-in", () => {
    const search = new URLSearchParams(
      "mode=register&callbackURL=solace-dev:///settings&passkeyName=This+Apple+device",
    );
    expect(readNativePasskeyBridgeParams(search)).toEqual({
      mode: "register",
      callbackURL: "solace-dev:///settings",
      bridgeToken: null,
      passkeyName: "This Apple device",
    });
    expect(getNativePasskeyBridgeCopy("register").title).toBe("Add a passkey");
    expect(getNativePasskeyBridgeCopy("sign-in").title).toBe(
      "Confirm it's you",
    );
  });

  it("appends bridge results onto the native callback url", () => {
    expect(
      buildNativePasskeyCallbackURL("solace://settings", {
        passkeyRegistered: true,
        oneTimeToken: "bridge-token",
      }),
    ).toBe("solace://settings?oneTimeToken=bridge-token&passkeyRegistered=1");
    expect(
      buildNativePasskeyCallbackURL("solace://calendar", {
        oneTimeToken: "login-token",
      }),
    ).toBe("solace://calendar?oneTimeToken=login-token");
  });

  it("extracts friendly error messages", () => {
    expect(
      getNativePasskeyBridgeError(
        new Error("Passkey sign-in failed."),
        "fallback",
      ),
    ).toBe("Passkey sign-in failed.");
    expect(getNativePasskeyBridgeError(null, "fallback")).toBe("fallback");
    expect(
      getNativePasskeyBridgeError(
        Object.assign(new Error("The operation either timed out or was not allowed."), {
          name: "NotAllowedError",
        }),
        "fallback",
        "Passkey authentication was cancelled.",
      ),
    ).toBe("Passkey authentication was cancelled.");
  });

  it("recognizes WebAuthn cancellation from the browser prompt", () => {
    expect(
      isPasskeyAuthCancelled(
        Object.assign(new Error("The operation either timed out or was not allowed."), {
          name: "NotAllowedError",
        }),
      ),
    ).toBe(true);
    expect(
      isPasskeyAuthCancelled({
        error: { name: "AbortError", message: "The operation was aborted." },
      }),
    ).toBe(true);
    expect(isPasskeyAuthCancelled("Passkey sign-in failed.")).toBe(false);
  });

  it("reports missing WebAuthn support", () => {
    expect(
      getWebAuthnSupportError({
        isSecureContext: false,
        origin: "http://example.com",
        PublicKeyCredential: function PublicKeyCredential() { },
      }),
    ).toContain("http://example.com");
    expect(
      getWebAuthnSupportError({
        isSecureContext: true,
        origin: "https://app.example.com",
        PublicKeyCredential: undefined,
      }),
    ).toBe("Passkeys are unavailable in this browser.");
    expect(
      getWebAuthnSupportError({
        isSecureContext: true,
        origin: "https://app.example.com",
        PublicKeyCredential: function PublicKeyCredential() { },
      }),
    ).toBeNull();
  });
});
