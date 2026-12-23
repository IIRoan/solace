import { expect, it, jest } from "@jest/globals";
import type { UpdateSettingsRequest, UserSettings } from "@workspace/calendar-core";

jest.mock("@/lib/auth-client", () => ({ authClient: {} }));
jest.mock("@/lib/auth-local-state", () => ({}));
jest.mock("@/lib/calendar-api-service", () => ({ calendarApiService: {} }));
jest.mock("@/lib/e2ee-api-service", () => ({ e2eeApiService: {} }));
jest.mock("@/lib/e2ee-crypto", () => ({}));
jest.mock("@/lib/e2ee-payloads", () => ({}));
jest.mock("@/lib/e2ee-storage", () => ({}));
jest.mock("@workspace/logger", () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

import { runMailSettingUpdate } from "@/components/mail/mail-command-palette-actions";

// This page loaded before the phone switched compact view and week numbers on.
const loaded = {
  timeFormat: "24h",
  compactView: false,
  showWeekNumbers: false,
} as Partial<UserSettings> as UserSettings;

function changeTimeFormat(save: () => Promise<void>) {
  const updateSettings = jest.fn<(data: UpdateSettingsRequest) => Promise<void>>(save);
  const setLocalSettings = jest.fn<(next: UserSettings) => void>();
  return {
    updateSettings,
    setLocalSettings,
    done: runMailSettingUpdate({
      localSettings: loaded,
      saving: false,
      key: "timeFormat",
      value: "12h",
      setLocalSettings,
      setSaving: () => {},
      updateSettings,
    }),
  };
}

it("saves only the changed setting, so what another device switched on stays on", async () => {
  const { done, updateSettings } = changeTimeFormat(async () => {});
  await done;
  expect(updateSettings.mock.calls).toEqual([[{ timeFormat: "12h" }]]);
});

it("shows the old value again when saving fails", async () => {
  const { done, setLocalSettings } = changeTimeFormat(async () => {
    throw new Error("offline");
  });
  await done;
  expect(setLocalSettings.mock.lastCall).toEqual([loaded]);
});
