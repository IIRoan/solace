import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { getReachability, reportReachability } from "@workspace/calendar-core";
import { HttpClient } from "../http-client";

const originalFetch = globalThis.fetch;
beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  reportReachability("api", true);
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
});

const client = new HttpClient({ baseURL: "https://fixture.test" });

it("marks the API unreachable on a 503 or a network failure and reachable on the next answer", async () => {
  globalThis.fetch = jest.fn(async () =>
    Response.json({ error: "Service Unavailable", message: "busy", statusCode: 503 }, { status: 503 }),
  );
  await expect(client.get("/api/settings", { retries: 0 })).rejects.toMatchObject({ statusCode: 503 });
  expect(getReachability().unreachable).toEqual(["api"]);

  globalThis.fetch = jest.fn(async () => Response.json({ ok: true }));
  await client.get("/api/settings", { retries: 0 });
  expect(getReachability().unreachable).toEqual([]);

  globalThis.fetch = jest.fn(async () => {
    throw new TypeError("Failed to fetch");
  });
  await expect(client.get("/api/settings", { retries: 0 })).rejects.toThrow();
  expect(getReachability().unreachable).toEqual(["api"]);
});

it("treats an ordinary error answer as a reachable API", async () => {
  reportReachability("api", false);
  globalThis.fetch = jest.fn(async () =>
    Response.json({ error: "Unauthorized", message: "no", statusCode: 401 }, { status: 401 }),
  );
  await expect(client.get("/api/settings", { retries: 0 })).rejects.toMatchObject({ statusCode: 401 });
  expect(getReachability().unreachable).toEqual([]);
  expect(getReachability().recovered).toEqual(["api"]);
  jest.runOnlyPendingTimers();
  expect(getReachability().recovered).toEqual([]);
});

it("does not call the API unreachable when only a site it asked was down, except for Mail's own server", async () => {
  globalThis.fetch = jest.fn(async () =>
    Response.json(
      { error: "Upstream Service Error", code: "UPSTREAM_SERVICE", message: "Unavailable", statusCode: 503 },
      { status: 503 },
    ),
  );
  await expect(
    client.post("/api/lists/places", { body: { query: "market" }, retries: 0 }),
  ).rejects.toMatchObject({ statusCode: 503 });
  expect(getReachability().unreachable).toEqual([]);

  await expect(client.get("/api/mail/config", { retries: 0 })).rejects.toMatchObject({ statusCode: 503 });
  expect(getReachability().unreachable).toEqual(["api"]);
});
