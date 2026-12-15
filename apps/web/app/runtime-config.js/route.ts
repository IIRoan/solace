import { connection } from "next/server";

import { readServerRuntimeConfig } from "@/lib/api-url";

/** Hands the browser this server's runtime URLs; the root layout loads it before any Next.js code. */
export async function GET(): Promise<Response> {
  await connection();
  const config = JSON.stringify(readServerRuntimeConfig()).replace(/</g, "\\u003c");
  return new Response(`window.__SOLACE_CONFIG__=Object.freeze(${config});\n`, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=60",
    },
  });
}
