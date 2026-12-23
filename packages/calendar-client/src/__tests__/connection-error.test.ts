import { afterEach, expect, it, jest } from "@jest/globals";

import { CalendarApiService } from "../calendar-api-service";
import { HttpClient } from "../http-client";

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
