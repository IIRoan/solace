/** @jest-environment node */

import { describe, expect, it } from "@jest/globals";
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

  it("runs only on the landing page and only when a session cookie is present", () => {
    expect(config.matcher).toEqual([
      {
        source: "/",
        has: [{ type: "cookie", key: "__Secure-better-auth.session_token" }],
      },
      {
        source: "/",
        has: [{ type: "cookie", key: "better-auth.session_token" }],
      },
    ]);
  });
});
