import {
  buildPasskeyBridgeUrl,
  isPasskeyBridgeOriginSecure,
  parsePasskeyBridgeCallback,
  registerBrowserPasskey,
  resolvePasskeyBridgeBaseUrl,
  signInWithBrowserPasskey,
} from "./passkey-browser-bridge";
import type { PasskeyRouteClient } from "./passkey-auth";
import { persistRenewedSessionCookie, rememberSessionTokenFromJar } from "./session-cookie";

const mockLog = jest.fn();
jest.mock("@workspace/logger", () => ({
  createLogger: () => {
    const write = (...args: unknown[]) => mockLog(...args);
    return { info: write, error: write, debug: write, warn: write, ok: write };
  },
}));

jest.mock("expo-linking", () => ({
  createURL: jest.fn((path: string) => `solace://${path.replace(/^\//, "")}`),
}));

jest.mock("./session-cookie", () => ({
  getSessionCookie: () => "better-auth.session_token=fixture-token",
  persistRenewedSessionCookie: jest.fn(async () => undefined),
  rememberSessionTokenFromJar: jest.fn(async () => undefined),
}));

function createNoopSubscription() {
  return { remove: jest.fn() };
}

function createRouteClient(
  responses: { data: unknown; error: { message?: string } | null }[],
): PasskeyRouteClient & { $fetch: jest.Mock } {
  return {
    $fetch: jest.fn(async (_path: string, options?: { onSuccess?: (context: { response: Response }) => Promise<void> }) => {
      const result = responses.shift();
      if (result?.data && options?.onSuccess) await options.onSuccess({ response: new Response(null, { headers: { "set-cookie": "solace-passkey-step-up=fixture-signed; Max-Age=1209600" } }) });
      return result;
    }),
  } as PasskeyRouteClient & { $fetch: jest.Mock };
}

describe("passkey browser bridge", () => {
  it("derives the web app base url from the API base url for local development", () => {
    expect(resolvePasskeyBridgeBaseUrl("http://192.168.88.246:4001/api")).toBe(
      "http://192.168.88.246:4000",
    );
  });

  it("builds browser bridge urls with the expected query params", () => {
    expect(
      buildPasskeyBridgeUrl({
        appBaseUrl: "https://app.example.com/",
        mode: "register",
        callbackUrl: "solace://settings",
        bridgeToken: "bridge-token",
        passkeyName: "This device",
      }),
    ).toBe(
      "https://app.example.com/passkey/native?mode=register&callbackURL=solace%3A%2F%2Fsettings&bridgeToken=bridge-token&passkeyName=This+device",
    );
  });

  it("parses one-time token and errors from bridge callbacks", () => {
    expect(
      parsePasskeyBridgeCallback(
        "solace://calendar?oneTimeToken=token-1&passkeyRegistered=1",
      ),
    ).toEqual({
      oneTimeToken: "token-1",
      passkeyRegistered: true,
      passkeyVerified: false,
      error: null,
    });
    expect(
      parsePasskeyBridgeCallback(
        "solace://calendar?oneTimeToken=token-2&passkeyVerified=1",
      ),
    ).toEqual({
      oneTimeToken: "token-2",
      passkeyRegistered: false,
      passkeyVerified: true,
      error: null,
    });
  });

  it("requires a secure passkey bridge origin", () => {
    expect(isPasskeyBridgeOriginSecure("https://app.example.com")).toBe(true);
    expect(isPasskeyBridgeOriginSecure("http://localhost:4000")).toBe(true);
    expect(isPasskeyBridgeOriginSecure("http://192.168.88.246:4000")).toBe(
      false,
    );
  });

  it("signs in through the browser bridge and exchanges the one-time token", async () => {
    const routeClient = createRouteClient([
      {
        data: { token: "handoff-ott" },
        error: null,
      },
      {
        data: {
          session: { token: "session-token" },
          user: { id: "user-1" },
        },
        error: null,
      },
      {
        data: { ok: true },
        error: null,
      },
    ]);

    const openAuthSessionAsync = jest.fn(async () => ({
      type: "success",
      url: "solace://sign-in?oneTimeToken=bridge-ott&passkeyVerified=1",
    }));

    await expect(
      signInWithBrowserPasskey(routeClient, {
        appBaseUrl: "https://app.example.com",
        createCallbackUrl: () => "solace://sign-in",
        addUrlListener: jest.fn(() => createNoopSubscription()),
        openAuthSessionAsync,
      }),
    ).resolves.toEqual({
      session: { token: "session-token" },
      user: { id: "user-1" },
    });

    expect(routeClient.$fetch).toHaveBeenNthCalledWith(
      1,
      "/one-time-token/generate",
      {
        method: "GET",
        throw: false,
      },
    );
    expect(openAuthSessionAsync).toHaveBeenCalledWith(
      "https://app.example.com/passkey/native?mode=sign-in&callbackURL=solace%3A%2F%2Fsign-in&bridgeToken=handoff-ott",
      "solace://sign-in",
    );
    expect(routeClient.$fetch).toHaveBeenNthCalledWith(
      2,
      "/one-time-token/verify",
      {
        method: "POST",
        body: { token: "bridge-ott" },
        throw: false,
      },
    );
    expect(routeClient.$fetch).toHaveBeenNthCalledWith(
      3,
      "/passkey-bridge/complete-step-up",
      {
        method: "POST",
        body: {},
        throw: false,
        onSuccess: expect.any(Function),
      },
    );
    expect(persistRenewedSessionCookie).toHaveBeenCalledWith(expect.any(Headers), expect.any(Headers));
    const received = jest.mocked(persistRenewedSessionCookie).mock.calls.at(-1)?.[0];
    expect(received?.get("set-cookie")).toContain("fixture-signed");
  });

  it("takes over the browser's session after it registered a passkey", async () => {
    const session = { session: { token: "verified-token" }, user: { id: "user-1" } };
    const routeClient = createRouteClient([
      { data: { token: "setup-ott" }, error: null },
      { data: session, error: null },
      { data: { ok: true }, error: null },
    ]);
    jest.mocked(rememberSessionTokenFromJar).mockClear();

    const openAuthSessionAsync = jest.fn(async () => ({
      type: "success",
      url: "solace://settings?oneTimeToken=back-ott&passkeyRegistered=1",
    }));

    await expect(
      registerBrowserPasskey(routeClient, "This device", {
        appBaseUrl: "https://app.example.com",
        createCallbackUrl: () => "solace://settings",
        addUrlListener: jest.fn(() => createNoopSubscription()),
        openAuthSessionAsync,
      }),
    ).resolves.toEqual(session);

    expect(routeClient.$fetch.mock.calls.map(([path, options]) => [path, options.body])).toEqual([
      ["/one-time-token/generate", undefined],
      ["/one-time-token/verify", { token: "back-ott" }],
      ["/passkey-bridge/complete-step-up", {}],
    ]);
    expect(rememberSessionTokenFromJar).toHaveBeenCalledTimes(1);

    expect(JSON.stringify(mockLog.mock.calls)).not.toMatch(/This device|setup-ott|back-ott|solace:\/\/settings/);
    expect(routeClient.$fetch).toHaveBeenCalledWith(
      "/one-time-token/generate",
      {
        method: "GET",
        throw: false,
      },
    );
    expect(openAuthSessionAsync).toHaveBeenCalledWith(
      "https://app.example.com/passkey/native?mode=register&callbackURL=solace%3A%2F%2Fsettings&bridgeToken=setup-ott&passkeyName=This+device",
      "solace://settings",
    );
  });

  it("accepts a callback captured from Linking even when the auth session result is not success", async () => {
    const routeClient = createRouteClient([
      {
        data: { token: "handoff-ott" },
        error: null,
      },
      {
        data: {
          session: { token: "session-token" },
          user: { id: "user-1" },
        },
        error: null,
      },
      {
        data: { ok: true },
        error: null,
      },
    ]);

    let listener: ((url: string) => void) | undefined;

    const resultPromise = signInWithBrowserPasskey(routeClient, {
      appBaseUrl: "https://app.example.com",
      createCallbackUrl: () => "solace:///sign-in",
      addUrlListener: jest.fn((nextListener: (url: string) => void) => {
        listener = nextListener;
        return createNoopSubscription();
      }),
      openAuthSessionAsync: jest.fn(
        async () =>
          new Promise((resolve) => {
            setTimeout(() => resolve({ type: "cancel", url: null }), 0);
          }),
      ),
    });

    while (!listener) {
      await Promise.resolve();
    }
    listener("solace:///sign-in?oneTimeToken=bridge-ott");

    await expect(resultPromise).resolves.toEqual({
      session: { token: "session-token" },
      user: { id: "user-1" },
    });
  });
});
