/** @jest-environment node */

import { afterEach, describe, expect, it } from "@jest/globals";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { config, proxy } from "@/proxy";

function request(path: string, cookie?: string) {
  return new NextRequest(new URL(path, "https://solace.test"), {
    headers: cookie ? { cookie } : {},
  });
}

describe("landing proxy", () => {
  it.each([
    "__Secure-better-auth.session_token=fixture.signature",
    "better-auth.session_token=fixture.signature",
  ])("sends a visitor with %s to the app", (cookie) => {
    const response = proxy(request("/", cookie));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://solace.test/home");
  });

  it("lets anonymous visitors and other cookies reach the landing page", () => {
    for (const cookie of [undefined, "theme=dark", "solace-test.session_token=x"]) {
      const response = proxy(request("/", cookie));
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("x-middleware-next")).toBe("1");
    }
  });

  it("never redirects a path other than the landing page", () => {
    const response = proxy(
      request("/privacy", "__Secure-better-auth.session_token=fixture"),
    );

    expect(response.headers.get("location")).toBeNull();
  });

  it("runs on every document route but not on build assets or public files", () => {
    const matches = (url: string) => unstable_doesMiddlewareMatch({ config, url });

    for (const url of ["/", "/login", "/calendar", "/mail", "/mail/link", "/home?x=1", "/admin"]) {
      expect(matches(url)).toBe(true);
    }
    for (const url of [
      "/_next/static/chunks/app.js",
      "/_next/image?url=%2Fx.png&w=64&q=75",
      "/runtime-config.js",
      "/favicon.ico",
      "/manifest.json",
    ]) {
      expect(matches(url)).toBe(false);
    }
  });
});

describe("content security policy", () => {
  const previousApiUrl = process.env.SOLACE_API_URL;
  afterEach(() => {
    if (previousApiUrl === undefined) delete process.env.SOLACE_API_URL;
    else process.env.SOLACE_API_URL = previousApiUrl;
  });

  const directive = (response: Response, name: string) =>
    response.headers
      .get("content-security-policy")
      ?.split(";")
      .map((part) => part.trim().split(/\s+/))
      .find(([directiveName]) => directiveName === name)
      ?.slice(1);

  it("names the API from the runtime env on each request", () => {
    process.env.SOLACE_API_URL = "https://api.one.test";
    expect(directive(proxy(request("/calendar")), "connect-src")).toContain("https://api.one.test");

    process.env.SOLACE_API_URL = "https://api.two.test";
    const connect = directive(proxy(request("/calendar")), "connect-src");
    expect(connect).toContain("https://api.two.test");
    expect(connect).not.toContain("https://api.one.test");
  });

  it("allows https form actions only on the mail link page", () => {
    process.env.SOLACE_API_URL = "https://api.solace.test";

    expect(directive(proxy(request("/mail/link")), "form-action")).toEqual([
      "'self'",
      "https://api.solace.test",
      "https:",
    ]);
    for (const path of ["/", "/mail", "/login", "/mail/link/other"]) {
      expect(directive(proxy(request(path)), "form-action")).toEqual([
        "'self'",
        "https://api.solace.test",
      ]);
    }
  });
});
