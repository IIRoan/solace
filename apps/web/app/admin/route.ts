import { connection } from "next/server";
import { getApiBaseUrl } from "@/lib/api-url";

/** Only the API receives the session cookie, so it checks the operator and sends the browser on to the mail host. */
export async function GET(): Promise<Response> {
  await connection();
  return new Response(null, {
    status: 302,
    headers: {
      "Cache-Control": "no-store",
      Location: new URL("/api/mail/admin", getApiBaseUrl()).href,
    },
  });
}
