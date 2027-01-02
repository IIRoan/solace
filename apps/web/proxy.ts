import { NextResponse, type NextRequest } from "next/server";
import { HOME_PATH } from "@/lib/app-routes";
import { buildContentSecurityPolicy } from "@/lib/security-headers";
import { SIGNED_IN_HINT_COOKIE } from "@/lib/signed-in-hint";

/** Sends signed-in visitors from the landing page to the app before any HTML, and sets the CSP from the runtime API URL. */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname === "/" && request.cookies.has(SIGNED_IN_HINT_COOKIE)) {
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
