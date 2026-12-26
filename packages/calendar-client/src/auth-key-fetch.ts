/** Better Auth's fetch with every password swapped for its auth key, so the API never receives a password. */

import { encryptionProtocolHeaders } from "@workspace/calendar-core/encryption-protocol";

type DeriveAuthKey = (password: string, email: string) => Promise<string>;
type Fetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

type PasswordRoute = { current?: string; next?: string };

const PASSWORD_ROUTES: Record<string, PasswordRoute> = {
  "/sign-in/email": { current: "password" },
  "/sign-up/email": { next: "password" },
  "/change-password": { current: "currentPassword", next: "newPassword" },
  "/recovery/complete": { next: "newPassword" },
};

const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

function routeFor(input: string | URL | Request): PasswordRoute | null {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  const { pathname } = new URL(url, "http://localhost");
  const match = Object.keys(PASSWORD_ROUTES).find((path) =>
    pathname.endsWith(path),
  );
  return match ? (PASSWORD_ROUTES[match] ?? null) : null;
}

function parseBody(
  body: RequestInit["body"] | undefined,
): Record<string, unknown> | null {
  if (typeof body !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? { ...parsed }
      : null;
  } catch {
    return null;
  }
}

function errorResponse(code: string, message: string): Response {
  return new Response(JSON.stringify({ code, message }), {
    status: 400,
    headers: { "content-type": "application/json" },
  });
}

/** The API only sees the key, so a new password's length rules are checked here, with Better Auth's error codes. */
function lengthError(password: unknown): Response | null {
  if (typeof password !== "string") return null;
  if (password.length < MIN_PASSWORD_LENGTH) {
    return errorResponse("PASSWORD_TOO_SHORT", "Password too short");
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return errorResponse("PASSWORD_TOO_LONG", "Password too long");
  }
  return null;
}

export function createAuthKeyFetch(
  deriveAuthKey: DeriveAuthKey,
  fetchImpl: Fetch = (input, init) => fetch(input, init),
): Fetch {
  return async (input, init) => {
    const headers = new Headers(
      input instanceof Request ? input.headers : undefined,
    );
    for (const [name, value] of Object.entries(encryptionProtocolHeaders()))
      headers.set(name, value);
    new Headers(init?.headers).forEach((value, name) =>
      headers.set(name, value),
    );
    init = { ...init, headers };
    const route = routeFor(input);
    const body = route ? parseBody(init?.body) : null;
    if (!route || !body) return fetchImpl(input, init);

    const rejected = route.next ? lengthError(body[route.next]) : null;
    if (rejected) return rejected;

    const email = typeof body.email === "string" ? body.email : "";
    const keyed = { ...body };
    for (const field of [route.current, route.next]) {
      const value = field ? body[field] : undefined;
      if (field && typeof value === "string") {
        keyed[field] = await deriveAuthKey(value, email);
      }
    }
    return fetchImpl(input, { ...init, body: JSON.stringify(keyed) });
  };
}
