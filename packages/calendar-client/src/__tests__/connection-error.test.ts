import { afterEach, expect, it, jest } from "@jest/globals";
import { NoopE2eeProvider } from "@workspace/e2ee";

import { AccountApiService } from "../account-api-service";
import { CalendarApiService } from "../calendar-api-service";
import { HttpClient } from "../http-client";

class UnlockedProvider extends NoopE2eeProvider {
  async captureSessionGuard() {
    return () => true;
  }
}

afterEach(() => {
  jest.restoreAllMocks();
});

it.each([
  ["Expo", new Error("fetch failed: java.net.ConnectException: Failed to connect to localhost/127.0.0.1:4001")],
  ["a browser", new TypeError("Failed to fetch")],
])("points at the connection when %s got no answer, without its own words", async (_source, failure) => {
  jest.spyOn(globalThis, "fetch").mockRejectedValue(failure);
  const service = new CalendarApiService(new HttpClient({ baseURL: "https://api.solace.test", retries: 0 }));
  await expect(service.getCalendars()).rejects.toMatchObject({
    message: "Couldn't reach Solace. Check your connection and try again.",
    statusCode: 0,
  });
});

it.each([
  ["deleting a calendar", (client: HttpClient) => new CalendarApiService(client).deleteCalendarAdvanced("calendar-1")],
  ["resetting settings", (client: HttpClient) => new CalendarApiService(client, new UnlockedProvider()).resetUserSettings()],
  ["removing the recovery kit", (client: HttpClient) => new AccountApiService(client).deleteRecoveryKit()],
])("asks once when %s gets no answer, so its confirmation can close", async (_action, run) => {
  const request = jest.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
  await expect(run(new HttpClient({ baseURL: "https://api.solace.test", retryDelay: 1 }))).rejects.toBeDefined();
  expect(request).toHaveBeenCalledTimes(1);
});
