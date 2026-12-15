import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";

import {
  getApiBaseUrl,
  getAppBaseUrl,
  getSafeAuthCallbackUrl,
  resolveAuthRedirectTarget,
} from "../../lib/api-url";
import { HOME_PATH } from "../../lib/app-routes";

const originalEnv = {
  SOLACE_API_URL: process.env.SOLACE_API_URL,
  SOLACE_APP_URL: process.env.SOLACE_APP_URL,
};

type TestGlobal = typeof globalThis & {
  window?: Window & typeof globalThis;
};

const testGlobal = globalThis as TestGlobal;
const originalWindow = testGlobal.window;

describe("api-url helpers", () => {
  beforeEach(() => {
    delete process.env.SOLACE_API_URL;
    delete process.env.SOLACE_APP_URL;
    delete testGlobal.window;
  });

  afterEach(() => {
    if (originalWindow) {
      testGlobal.window = originalWindow;
    } else {
      delete testGlobal.window;
    }

    process.env.SOLACE_API_URL = originalEnv.SOLACE_API_URL;
    process.env.SOLACE_APP_URL = originalEnv.SOLACE_APP_URL;
  });

  it("prefers SOLACE_API_URL when provided", () => {
    process.env.SOLACE_API_URL = "https://api.solace.test";

    expect(getApiBaseUrl()).toBe("https://api.solace.test");
  });

  it("reads the browser's URLs from the runtime config, never its build env", () => {
    process.env.SOLACE_API_URL = "https://api.build.test";
    process.env.SOLACE_APP_URL = "https://app.build.test";
    testGlobal.window = {
      location: { origin: "https://app.solace.test" },
      __SOLACE_CONFIG__: {
        apiUrl: "https://api.solace.test",
        appUrl: "https://app.solace.test",
      },
    } as Window & typeof globalThis;

    expect(getApiBaseUrl()).toBe("https://api.solace.test");
    expect(getAppBaseUrl()).toBe("https://app.solace.test");
    expect(getSafeAuthCallbackUrl("https://api.build.test/x")).toBeNull();
  });

  it("falls back to port 4001 on the browser host without a runtime config", () => {
    testGlobal.window = {
      location: { origin: "https://dev.solace.test:4000" },
    } as Window & typeof globalThis;

    expect(getApiBaseUrl()).toBe("https://dev.solace.test:4001");
    expect(getAppBaseUrl()).toBe("https://dev.solace.test:4000");
  });

  it("remaps a localhost API url to the current browser host on LAN", () => {
    testGlobal.window = {
      location: {
        origin: "http://192.168.88.246:4000",
      },
      __SOLACE_CONFIG__: { apiUrl: "http://localhost:4001" },
    } as Window & typeof globalThis;

    expect(getApiBaseUrl()).toBe("http://192.168.88.246:4001");
  });

  it("falls back to localhost when no env is set", () => {
    expect(getApiBaseUrl()).toBe("http://localhost:4001");
  });

  it("uses SOLACE_APP_URL as the app base url", () => {
    process.env.SOLACE_APP_URL = "https://app.solace.test";

    expect(getAppBaseUrl()).toBe("https://app.solace.test");
  });

  it("remaps a localhost app url to the current browser host on LAN", () => {
    testGlobal.window = {
      location: {
        origin: "http://192.168.88.246:4000",
      },
      __SOLACE_CONFIG__: { appUrl: "http://localhost:4000" },
    } as Window & typeof globalThis;

    expect(getAppBaseUrl()).toBe("http://192.168.88.246:4000");
  });

  it("rejects callback urls from untrusted origins", () => {
    process.env.SOLACE_APP_URL = "https://app.solace.test";
    process.env.SOLACE_API_URL = "https://api.solace.test";

    expect(getSafeAuthCallbackUrl("https://evil.test/steal")).toBeNull();
  });

  it("accepts relative callback urls and resolves them against the app origin", () => {
    process.env.SOLACE_APP_URL = "https://app.solace.test";

    expect(getSafeAuthCallbackUrl("/calendar?from=signin")).toBe(
      "https://app.solace.test/calendar?from=signin",
    );
  });

  it("returns an internal redirect target when the callback stays on the app origin", () => {
    process.env.SOLACE_APP_URL = "https://app.solace.test";

    expect(
      resolveAuthRedirectTarget(
        "/fallback",
        "https://app.solace.test/settings#security",
      ),
    ).toEqual({
      href: "/settings#security",
      external: false,
    });
  });

  it("returns an external redirect target when the callback points at the api origin", () => {
    process.env.SOLACE_APP_URL = "https://app.solace.test";
    process.env.SOLACE_API_URL = "https://api.solace.test";

    expect(
      resolveAuthRedirectTarget(
        "/fallback",
        "https://api.solace.test/auth/callback?ok=1",
      ),
    ).toEqual({
      href: "https://api.solace.test/auth/callback?ok=1",
      external: true,
    });
  });

  it("keeps next paths that resolve to another origin on the app", () => {
    process.env.SOLACE_APP_URL = "https://app.solace.test";

    for (const nextPath of [
      "//evil.test/phish",
      "/\\evil.test/phish",
      "/\t/evil.test/phish",
      "https://evil.test/phish",
      "/.//evil.test/phish",
      "/..//evil.test/phish",
      "/%2e//evil.test/phish",
      "/./\\evil.test/phish",
    ]) {
      expect(resolveAuthRedirectTarget(nextPath, null)).toEqual({
        href: HOME_PATH,
        external: false,
      });
    }
    expect(resolveAuthRedirectTarget("/admin?tab=1#top", null)).toEqual({
      href: "/admin?tab=1#top",
      external: false,
    });
  });

  it("never turns a same-origin callback into a protocol-relative path", () => {
    process.env.SOLACE_APP_URL = "https://app.solace.test";

    for (const callbackUrl of [
      "https://app.solace.test//evil.test/phish",
      "https://app.solace.test/.//evil.test/phish",
      "/./\\evil.test/phish",
    ]) {
      expect(resolveAuthRedirectTarget("/calendar", callbackUrl)).toEqual({
        href: "/calendar",
        external: false,
      });
    }
  });

  it("falls back to a safe relative next path when the callback is invalid", () => {
    process.env.SOLACE_APP_URL = "https://app.solace.test";

    expect(
      resolveAuthRedirectTarget("https://evil.test/phish", "http://[::1"),
    ).toEqual({
      href: HOME_PATH,
      external: false,
    });
  });
});
