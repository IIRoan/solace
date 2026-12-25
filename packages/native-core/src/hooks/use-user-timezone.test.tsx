/** @jest-environment jsdom */

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { useUserTimezone } from "./use-user-timezone";

const mockRead = jest.fn();
jest.mock("@workspace/native-core/lib/api", () => ({
  calendarApiService: { getUserSettings: () => mockRead() },
}));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({
  useAuth: () => ({ isAuthenticated: true }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const settle = async () => {
  for (let turn = 0; turn < 3; turn += 1) {
    await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  }
};

function Zone() {
  return <p>{useUserTimezone()}</p>;
}

it("keeps the account's zone when reading the settings again fails", async () => {
  mockRead.mockResolvedValueOnce({ timezone: "Asia/Tokyo" }).mockRejectedValue(new Error("offline"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <Zone />
      </QueryClientProvider>,
    ),
  );
  await settle();
  expect(container.textContent).toBe("Asia/Tokyo");

  await client.invalidateQueries({ queryKey: QUERY_KEYS.settings() });
  await settle();

  expect(client.getQueryState(QUERY_KEYS.settings())?.status).toBe("error");
  expect(container.textContent).toBe("Asia/Tokyo");
  await act(async () => root.unmount());
});
