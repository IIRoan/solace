import { runInNewContext } from "node:vm";

import { afterEach, expect, it, jest } from "@jest/globals";

const mockConnection = jest.fn(async () => undefined);

jest.mock("next/server", () => ({ connection: () => mockConnection() }));

import { GET } from "../../app/runtime-config.js/route";

const previous = {
  SOLACE_API_URL: process.env.SOLACE_API_URL,
  SOLACE_APP_URL: process.env.SOLACE_APP_URL,
};

afterEach(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function runConfig() {
  const response = await GET();
  const window: { __SOLACE_CONFIG__?: unknown } = {};
  const body = await response.text();
  runInNewContext(body, { window });
  return { response, body, config: window.__SOLACE_CONFIG__ };
}

it("hands the browser the server's runtime URLs as a frozen script", async () => {
  process.env.SOLACE_API_URL = "https://api.solace.test";
  process.env.SOLACE_APP_URL = "https://app.solace.test";

  const { response, config } = await runConfig();

  expect(response.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
  expect(response.headers.get("Cache-Control")).toBe("public, max-age=60");
  expect(config).toEqual({ apiUrl: "https://api.solace.test", appUrl: "https://app.solace.test" });
  expect(Object.isFrozen(config)).toBe(true);
  expect(mockConnection).toHaveBeenCalled();
});

it("leaves unset or empty URLs out so the development fallbacks apply", async () => {
  delete process.env.SOLACE_API_URL;
  process.env.SOLACE_APP_URL = "";

  expect((await runConfig()).config).toEqual({});
});

it("cannot close a script element or break out of the object", async () => {
  process.env.SOLACE_API_URL = 'https://api.solace.test/</script><script>alert(1)</script>"});alert(1);({"';

  const { body, config } = await runConfig();

  expect(body).not.toContain("<");
  expect(config).toEqual({ apiUrl: process.env.SOLACE_API_URL });
});
