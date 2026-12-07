import { NextResponse, type NextRequest } from "next/server";
import { HOME_PATH } from "@/lib/app-routes";

/** Production sets the `__Secure-` cookie on the root domain; local development sets the bare one on the API host. */
const SESSION_COOKIE_NAMES = [
  "__Secure-better-auth.session_token",
  "better-auth.session_token",
] as const;

/** Sends signed-in visitors from the landing page to the app before any HTML; `/home` still checks the session itself. */
export function proxy(request: NextRequest) {
  const hasSessionCookie = SESSION_COOKIE_NAMES.some((name) =>
    request.cookies.has(name),
  );
  if (request.nextUrl.pathname !== "/" || !hasSessionCookie) {
    return NextResponse.next();
  }
  return NextResponse.redirect(new URL(HOME_PATH, request.url));
}

export const config = {
  matcher: [
    {
      source: "/",
      has: [{ type: "cookie", key: "__Secure-better-auth.session_token" }],
    },
    {
      source: "/",
      has: [{ type: "cookie", key: "better-auth.session_token" }],
    },
  ],
};
