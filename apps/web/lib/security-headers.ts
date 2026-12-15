/** No nonces: static Cache Components shells cannot carry one and App Router streams RSC inline. */

type SecurityHeaderEnv = {
  NODE_ENV?: string;
  SOLACE_API_URL?: string;
};

type Header = { key: string; value: string };

function toOrigin(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLoopbackHttp(origin: string | null): boolean {
  if (!origin) return false;
  const url = new URL(origin);
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

function unique(values: Array<string | null>): string[] {
  return Array.from(new Set(values.filter((value): value is string => Boolean(value))));
}

export function buildContentSecurityPolicy(
  env: SecurityHeaderEnv,
  { allowHttpsFormActions = false }: { allowHttpsFormActions?: boolean } = {},
): string {
  const isDev = env.NODE_ENV === "development";
  const apiOrigin = toOrigin(env.SOLACE_API_URL);

  const directives: Array<[string, string[]]> = [
    ["default-src", ["'self'"]],
    [
      "script-src",
      // wasm-unsafe-eval: hash-wasm (argon2id vault KDF). unsafe-eval only for React dev tooling.
      ["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", ...(isDev ? ["'unsafe-eval'"] : [])],
    ],
    // Inline event handlers stay blocked even though Next's inline RSC scripts need 'unsafe-inline'.
    ["script-src-attr", ["'none'"]],
    // Inline styles come from React, next/font, and mail HTML in the srcdoc reader frame.
    ["style-src", ["'self'", "'unsafe-inline'"]],
    // https: covers avatar URLs and opted-in mail images; the reader frame's CSP still blocks them.
    ["img-src", unique(["'self'", "data:", "blob:", "https:", apiOrigin])],
    ["font-src", ["'self'", "data:"]],
    [
      "connect-src",
      unique([
        "'self'",
        apiOrigin,
        "blob:",
        "data:",
        // Dev: HMR websocket and the loopback API remapped to LAN hosts (lib/api-url.ts).
        ...(isDev ? ["ws:", "wss:", "http:", "https:"] : []),
      ]),
    ],
    ["media-src", ["'self'", "blob:", "data:"]],
    ["worker-src", ["'self'", "blob:"]],
    ["manifest-src", ["'self'"]],
    // Only the srcdoc mail reader frames remain; nothing loads the API or another origin in a frame.
    ["frame-src", ["'self'"]],
    ["object-src", ["'none'"]],
    ["base-uri", ["'self'"]],
    // Only /mail/link posts out: the RFC 8058 one-click unsubscribe form to the list sender.
    ["form-action", unique(["'self'", apiOrigin, allowHttpsFormActions ? "https:" : null])],
    ["frame-ancestors", ["'none'"]],
  ];

  const policy = directives.map(([name, sources]) => `${name} ${sources.join(" ")}`);
  // An http loopback API (the web E2E stack) cannot be upgraded; deployed APIs are https.
  if (!isDev && !isLoopbackHttp(apiOrigin)) policy.push("upgrade-insecure-requests");
  return policy.join("; ");
}

export const PERMISSIONS_POLICY = [
  "accelerometer=()",
  "autoplay=()",
  "bluetooth=()",
  "browsing-topics=()",
  "camera=()",
  "display-capture=()",
  "geolocation=()",
  "gyroscope=()",
  "hid=()",
  "magnetometer=()",
  "microphone=()",
  "midi=()",
  "payment=()",
  "serial=()",
  "usb=()",
  "xr-spatial-tracking=()",
  // Passkeys (Better Auth WebAuthn) must keep working on our own origin.
  "publickey-credentials-create=(self)",
  "publickey-credentials-get=(self)",
].join(", ");

const BASE_HEADERS: Header[] = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: PERMISSIONS_POLICY },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "X-Frame-Options", value: "DENY" },
];

/** Entries for `headers()` in next.config.ts; `proxy.ts` adds the CSP per request. Later entries override earlier keys. */
export const SECURITY_HEADER_ROUTES = [
  { source: "/:path*", headers: BASE_HEADERS },
  { source: "/mail/link", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
];
