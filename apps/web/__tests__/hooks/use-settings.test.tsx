/** @jest-environment jsdom */

import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { UpdateSettingsRequest, UserSettings } from "@workspace/calendar-core";

let mockStored: Partial<UserSettings>;
let mockSaves: { finish: () => void; fail: () => void }[];
jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: {
    getUserSettings: async () => ({ ...mockStored }),
    updateUserSettings: (update: UpdateSettingsRequest) =>
      new Promise((resolve, reject) => {
        mockSaves.push({
          finish: () => {
            mockStored = { ...mockStored, ...update };
            resolve({ ...mockStored });
          },
          fail: () => reject(new Error("offline")),
        });
      }),
  },
}));
jest.mock("@/lib/auth-client", () => ({ useSession: () => ({ data: { user: { id: "user-1" } } }) }));

import { useSettingsState } from "@/hooks/use-settings";
import { webQueryKeys } from "@/lib/query-keys";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
notifyManager.setScheduler(queueMicrotask);

let hook: ReturnType<typeof useSettingsState> | undefined;
let root: Root;

function Harness() {
  const current = useSettingsState();
  useLayoutEffect(() => {
    hook = current;
  });
  return null;
}

/** Runs a step and lets every microtask it starts finish, React Query's notices included. */
const step = (run: () => unknown) =>
  act(async () => {
    run();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

/** Switches week numbers and then compact view on before the first of them is saved. */
beforeEach(async () => {
  mockStored = { showWeekNumbers: false, compactView: false };
  mockSaves = [];
  const client = new QueryClient();
  client.setQueryData(webQueryKeys.settings("user-1"), mockStored);
  root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>,
    ),
  );
  for (const change of [{ showWeekNumbers: true }, { compactView: true }])
    await step(() => hook?.updateSettings(change).catch(() => undefined));
  expect(hook?.settings).toMatchObject({ showWeekNumbers: true, compactView: true });
});

afterEach(() => act(() => root.unmount()));

it("keeps a change shown while an earlier one is saved", async () => {
  for (const save of [0, 1]) {
    await step(() => mockSaves[save]?.finish());
    expect(hook?.settings).toMatchObject({ showWeekNumbers: true, compactView: true });
  }
});

it("takes back only the change that failed", async () => {
  await step(() => mockSaves[0]?.fail());
  expect(hook?.settings).toMatchObject({ showWeekNumbers: false, compactView: true });
  await step(() => mockSaves[1]?.finish());
  expect(hook?.settings).toMatchObject({ showWeekNumbers: false, compactView: true });
});
