import { API_URL, APP_URL } from "./fixture";

/** Refuses a web server that would hand the browser a deployed API instead of the disposable loopback one. */
export default async function globalSetup() {
  const script = await (await fetch(`${APP_URL}/runtime-config.js`)).text();
  const policy = (await fetch(`${APP_URL}/login`)).headers.get("content-security-policy") ?? "";
  const connect = policy.split(";").find((directive) => directive.trim().startsWith("connect-src")) ?? "";
  if (
    !script.includes(`"apiUrl":${JSON.stringify(API_URL)}`) ||
    !connect.split(/\s+/).includes(API_URL) ||
    connect.includes("https://")
  ) {
    throw new Error(`The web server must run with SOLACE_API_URL=${API_URL}; restart apps/web with the E2E env`);
  }
}
