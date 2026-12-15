import { NextResponse, type NextRequest } from "next/server";
import { HOME_PATH } from "@/lib/app-routes";
import { buildContentSecurityPolicy } from "@/lib/security-headers";

/** Production sets the `__Secure-` cookie on the root domain; local development sets the bare one on the API host. */
const SESSION_COOKIE_NAMES = [
  "__Secure-better-auth.session_token",
  "better-auth.session_token",
] as const;

/** Sends signed-in visitors from the landing page to the app before any HTML, and sets the CSP from the runtime API URL. */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (
    pathname === "/" &&
    SESSION_COOKIE_NAMES.some((name) => request.cookies.has(name))
  ) {
    return NextResponse.redirect(new URL(HOME_PATH, request.url));
  }
  const response = NextResponse.next();
  response.headers.set(
    "Content-Security-Policy",
    buildContentSecurityPolicy(process.env, {
      allowHttpsFormActions: pathname === "/mail/link",
    }),
  );
  return response;
}

export const config = {
  // Every document route; build assets and public files need no CSP.
  matcher: ["/((?!_next/static|_next/image|.*\\.[^/]+$).*)"],
};
