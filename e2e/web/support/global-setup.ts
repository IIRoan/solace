import { API_URL, APP_URL } from "./fixture";

/** Refuses a web server that would hand the browser a deployed API instead of the disposable loopback one. */
export default async function globalSetup() {
  const script = await (await fetch(`${APP_URL}/runtime-config.js`)).text();
  const json = /Object\.freeze\((\{.*\})\);/s.exec(script)?.[1];
  const config: unknown = json ? JSON.parse(json) : null;
  if (typeof config !== "object" || config === null || !("apiUrl" in config) || config.apiUrl !== API_URL) {
    throw new Error(`The web server must run with SOLACE_API_URL=${API_URL}; restart apps/web with the E2E env`);
  }
}
