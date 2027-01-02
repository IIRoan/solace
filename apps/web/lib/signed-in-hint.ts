import { AUTH_SESSION_LIFETIME_SECONDS } from "@workspace/calendar-core/auth-session";

export const SIGNED_IN_HINT_COOKIE = "solace-signed-in";

/** The session cookie stays on the API host; this one holds no secret and only tells the proxy to open the app instead of the landing page. */
export function setSignedInHint(signedIn: boolean): void {
  if (typeof document === "undefined") return;
  const maxAge = signedIn ? AUTH_SESSION_LIFETIME_SECONDS : 0;
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${SIGNED_IN_HINT_COOKIE}=1; Path=/; Max-Age=${maxAge}; SameSite=Lax${secure}`;
}
