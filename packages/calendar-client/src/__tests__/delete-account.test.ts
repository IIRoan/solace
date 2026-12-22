import { afterEach, expect, it, jest } from "@jest/globals";

import { CalendarApiService } from "../calendar-api-service";
import { HttpClient } from "../http-client";

const request = { currentPassword: "synthetic-auth-key" };

function serviceAnswering(status: number, body: string): CalendarApiService {
  jest.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(body, { status }));
  return new CalendarApiService(new HttpClient({ baseURL: "https://api.solace.test", retryDelay: 1 }));
}

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it("sends the password proof once, so a failure never uses up the attempts left", async () => {
  const fetchMock = jest.spyOn(globalThis, "fetch").mockImplementation(
    async () =>
      new Response(JSON.stringify({ error: "Upstream Service Error", message: "Try again in a moment.", statusCode: 503 }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      }),
  );
  const service = new CalendarApiService(new HttpClient({ baseURL: "https://api.solace.test", retryDelay: 1 }));
  await expect(service.deleteAccount({ currentPassword: "synthetic-auth-key" })).rejects.toMatchObject({
    message: "Try again in a moment.",
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] ?? [];
  expect(url).toBe("https://api.solace.test/api/account");
  expect(init?.method).toBe("DELETE");
  expect(new Headers(init?.headers).get("Content-Type")).toBe("application/json");
  expect(JSON.parse(String(init?.body))).toEqual({ currentPassword: "synthetic-auth-key" });
});

it("treats an account another request already deleted as deleted, but never a gateway's 404", async () => {
  const gone = { error: "Not Found", message: "User account not found", statusCode: 404 };
  await expect(serviceAnswering(404, JSON.stringify(gone)).deleteAccount(request)).resolves.toEqual({ confirmed: true });
  await expect(serviceAnswering(404, "404 page not found").deleteAccount(request)).rejects.toMatchObject({
    statusCode: 404,
  });
  const unrouted = { ...gone, message: "Not Found" };
  await expect(serviceAnswering(404, JSON.stringify(unrouted)).deleteAccount(request)).rejects.toMatchObject({
    statusCode: 404,
  });
});

it("waits a minute for the answer, because the mailbox goes first", async () => {
  jest.useFakeTimers();
  let aborted = false;
  jest.spyOn(globalThis, "fetch").mockImplementation(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
        });
      }),
  );
  const service = new CalendarApiService(new HttpClient({ baseURL: "https://api.solace.test" }));
  const answer = expect(service.deleteAccount(request)).rejects.toMatchObject({ error: "Timeout Error" });
  await jest.advanceTimersByTimeAsync(59_000);
  expect(aborted).toBe(false);
  await jest.advanceTimersByTimeAsync(1_000);
  expect(aborted).toBe(true);
  await answer;
});

it("never shows a proxy's error page as a message", async () => {
  const page = "<html><body><h1>502 Bad Gateway</h1></body></html>";
  await expect(serviceAnswering(502, page).deleteAccount(request)).rejects.toEqual({
    error: "HTTP Error",
    message: "Solace did not answer as expected. Try again in a moment.",
    statusCode: 502,
    details: [],
  });
});

it("answers whether the deletion is confirmed, because an ended session proves nothing", async () => {
  const deleted = { success: true, message: "Account deleted successfully", deletedUserId: "user-1" };
  await expect(serviceAnswering(200, JSON.stringify(deleted)).deleteAccount(request)).resolves.toEqual({
    confirmed: true,
  });
  const ended = { error: "Unauthorized", message: "Unauthorized access", statusCode: 401 };
  await expect(serviceAnswering(401, JSON.stringify(ended)).deleteAccount(request)).resolves.toEqual({
    confirmed: false,
  });
  const refused = { error: "Validation Error", message: "Incorrect password", statusCode: 400 };
  await expect(serviceAnswering(400, JSON.stringify(refused)).deleteAccount(request)).rejects.toMatchObject({
    message: "Incorrect password",
  });
});
