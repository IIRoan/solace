import { describe, expect, it } from "@jest/globals";

import {
  buildContentSecurityPolicy,
  PERMISSIONS_POLICY,
  SECURITY_HEADER_ROUTES,
} from "../../lib/security-headers";

const PRODUCTION_ENV = {
  NODE_ENV: "production",
  SOLACE_API_URL: "https://api.solace.onl/",
};

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split(";").map((part) => {
      const [name = "", ...sources] = part.trim().split(/\s+/);
      return [name, sources];
    }),
  );
}

function headerMap(headers: Array<{ key: string; value: string }>) {
  return Object.fromEntries(headers.map((header) => [header.key, header.value]));
}

describe("buildContentSecurityPolicy", () => {
  it("derives connect/form hosts from env and frames no other origin", () => {
    const csp = directives(buildContentSecurityPolicy(PRODUCTION_ENV));

    expect(csp.get("connect-src")).toEqual([
      "'self'",
      "https://api.solace.onl",
      "blob:",
      "data:",
    ]);
    expect(csp.get("frame-src")).toEqual(["'self'"]);
    expect(csp.get("form-action")).toEqual(["'self'", "https://api.solace.onl"]);
  });

  it("is strict about framing, plugins, base and scripts in production", () => {
    const csp = directives(buildContentSecurityPolicy(PRODUCTION_ENV));

    expect(csp.get("frame-ancestors")).toEqual(["'none'"]);
    expect(csp.get("object-src")).toEqual(["'none'"]);
    expect(csp.get("base-uri")).toEqual(["'self'"]);
    expect(csp.get("default-src")).toEqual(["'self'"]);
    expect(csp.get("script-src")).toEqual(["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'"]);
    expect(csp.get("script-src-attr")).toEqual(["'none'"]);
    expect(csp.get("worker-src")).toEqual(["'self'", "blob:"]);
    expect(csp.get("img-src")).toEqual(["'self'", "data:", "blob:", "https:", "https://api.solace.onl"]);
    expect(csp.has("upgrade-insecure-requests")).toBe(true);
  });

  it("only relaxes eval and connect sources in development", () => {
    const csp = directives(
      buildContentSecurityPolicy({ NODE_ENV: "development", SOLACE_API_URL: "http://localhost:4001" }),
    );

    expect(csp.get("script-src")).toContain("'unsafe-eval'");
    expect(csp.get("script-src-attr")).toEqual(["'none'"]);
    expect(csp.get("connect-src")).toEqual(
      expect.arrayContaining(["http://localhost:4001", "ws:", "wss:"]),
    );
    expect(csp.get("img-src")).toEqual(["'self'", "data:", "blob:", "https:", "http://localhost:4001"]);
    expect(csp.has("upgrade-insecure-requests")).toBe(false);
  });

  it("skips upgrade-insecure-requests only for an http loopback API", () => {
    const upgrades = (apiUrl: string) =>
      directives(buildContentSecurityPolicy({ NODE_ENV: "production", SOLACE_API_URL: apiUrl })).has(
        "upgrade-insecure-requests",
      );

    expect(upgrades("http://localhost:4001")).toBe(false);
    expect(upgrades("http://127.0.0.1:4001")).toBe(false);
    expect(upgrades("http://[::1]:4001")).toBe(false);
    expect(upgrades("https://api.solace.onl")).toBe(true);
    expect(upgrades("https://localhost:4001")).toBe(true);
    expect(upgrades("http://api.solace.test")).toBe(true);
    expect(upgrades("http://localhost.evil.test:4001")).toBe(true);
  });

  it("ignores missing or non-http env values", () => {
    const csp = directives(
      buildContentSecurityPolicy({ NODE_ENV: "production", SOLACE_API_URL: "javascript:alert(1)" }),
    );

    expect(csp.get("connect-src")).toEqual(["'self'", "blob:", "data:"]);
    expect(csp.get("frame-src")).toEqual(["'self'"]);
  });
});

describe("SECURITY_HEADER_ROUTES", () => {
  // Mirrors next.config headers(): every matching entry applies and later keys win.
  const headersFor = (path: string) =>
    Object.assign(
      {},
      ...SECURITY_HEADER_ROUTES.filter(
        (route) => route.source === "/:path*" || route.source === path,
      ).map((route) => headerMap(route.headers)),
    ) as Record<string, string>;

  it("applies the static header set to every path and leaves the CSP to the proxy", () => {
    const [allRoutes] = SECURITY_HEADER_ROUTES;

    expect(allRoutes?.source).toBe("/:path*");
    expect(headerMap(allRoutes?.headers ?? [])).toEqual({
      "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Permissions-Policy": PERMISSIONS_POLICY,
    });
    for (const route of SECURITY_HEADER_ROUTES) {
      expect(headerMap(route.headers)["Content-Security-Policy"]).toBeUndefined();
    }
  });

  it("keeps passkeys enabled while disabling device features", () => {
    expect(PERMISSIONS_POLICY).toContain("publickey-credentials-get=(self)");
    expect(PERMISSIONS_POLICY).toContain("publickey-credentials-create=(self)");
    for (const feature of ["camera", "microphone", "geolocation", "payment", "usb"]) {
      expect(PERMISSIONS_POLICY).toContain(`${feature}=()`);
    }
  });

  it("drops the referrer only on the mail link page", () => {
    expect(SECURITY_HEADER_ROUTES.map((route) => route.source)).toEqual(["/:path*", "/mail/link"]);
    expect(headersFor("/mail/link")["Referrer-Policy"]).toBe("no-referrer");
    expect(headersFor("/mail/link")["X-Frame-Options"]).toBe("DENY");
    for (const path of ["/mail", "/calendar", "/login", "/mail/link/other"]) {
      expect(headersFor(path)["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    }
  });
});
