import { expect, it, jest } from "@jest/globals";
import { HttpClient } from "../http-client";

it("revives nested instants and token lists while leaving other strings alone", async () => {
  const instant = "2026-01-02T03:04:05.000Z";
  const body = [
    { start: instant, title: instant, nested: { createdAt: instant, blindIndexTokens: '["a"]' } },
    { end: null, blindIndexTokens: "broken" },
    { blindIndexTokens: "{}" },
  ];
  const fetcher = jest.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(body));
  try {
    const client = new HttpClient({ baseURL: "https://api.test", retries: 0 });
    await expect(client.get<typeof body>("/events")).resolves.toEqual([
      { start: new Date(instant), title: instant, nested: { createdAt: new Date(instant), blindIndexTokens: ["a"] } },
      { end: null, blindIndexTokens: [] },
      { blindIndexTokens: [] },
    ]);
  } finally {
    fetcher.mockRestore();
  }
});
