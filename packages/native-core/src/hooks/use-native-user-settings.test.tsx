/** @jest-environment jsdom */

import React, { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { UpdateSettingsRequest, UserSettings } from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { useNativeUserSettings } from "./use-native-user-settings";

let mockStored: Partial<UserSettings>;
let mockSaves: { finish: () => void; fail: () => void }[];
const mockToast = jest.fn();
const mockRead = jest.fn(async () => ({ ...mockStored }));

jest.mock("@workspace/native-core/lib/api", () => ({
  calendarApiService: {
    getUserSettings: () => mockRead(),
    updateUserSettings: (update: UpdateSettingsRequest) =>
      new Promise((resolve, reject) => {
        mockSaves.push({
          finish: () => {
            mockStored = { ...mockStored, ...update };
            resolve(mockStored);
          },
          fail: () => reject(new Error("offline")),
        });
      }),
  },
}));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({
  useToast: () => ({ toast: mockToast }),
}));

const shown: (boolean | undefined)[] = [];
let hook: ReturnType<typeof useNativeUserSettings> | undefined;
let client: QueryClient;
let root: Root;

function Harness() {
  const current = useNativeUserSettings();
  useLayoutEffect(() => {
    hook = current;
    shown.push(current.settings?.compactView);
  });
  return null;
}

/** Switches week numbers and then compact view on before the first of them is saved. */
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mockStored = { showWeekNumbers: false, compactView: false };
  mockSaves = [];
  client = new QueryClient();
  client.setQueryData(QUERY_KEYS.settings(), mockStored);
  root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>,
    ),
  );
  await act(async () => hook?.updateSetting({ showWeekNumbers: true }));
  await act(async () => hook?.updateSetting({ compactView: true }));
  expect(hook?.settings).toMatchObject({ showWeekNumbers: true, compactView: true });
  shown.length = 0;
  mockRead.mockClear();
  mockToast.mockClear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
});

it("reads the settings again only once the last of two quick changes is saved", async () => {
  await act(async () => mockSaves[0]?.finish());
  expect(mockRead).not.toHaveBeenCalled();
  await act(async () => mockSaves[1]?.finish());

  expect(mockRead).toHaveBeenCalledTimes(1);
  expect(shown).not.toContain(false);
  expect(hook?.settings).toMatchObject({ showWeekNumbers: true, compactView: true });
});

it("takes back only the change that failed and says so", async () => {
  await act(async () => mockSaves[0]?.fail());
  expect(hook?.settings).toMatchObject({ showWeekNumbers: false, compactView: true });
  expect(mockToast.mock.calls).toEqual([["Setting not saved. Check your connection and try again.", "error"]]);
  await act(async () => mockSaves[1]?.finish());

  expect(shown).not.toContain(false);
  expect(hook?.settings).toMatchObject({ showWeekNumbers: false, compactView: true });
});
