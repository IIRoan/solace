/** @jest-environment node */

import { afterEach, expect, it, jest } from "@jest/globals";

// Outside a request there is no prerender to stop, so connection() only has to resolve.
jest.mock("next/server", () => ({ connection: async () => undefined }));

import { GET } from "@/app/admin/route";

const previous = process.env.SOLACE_API_URL;

afterEach(() => {
  if (previous === undefined) delete process.env.SOLACE_API_URL;
  else process.env.SOLACE_API_URL = previous;
});

it("sends the operator to the configured API, which alone can read the session", async () => {
  process.env.SOLACE_API_URL = "https://api.solace.test";
  const response = await GET();
  expect(response.status).toBe(302);
  expect(response.headers.get("Location")).toBe("https://api.solace.test/api/mail/admin");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
});
