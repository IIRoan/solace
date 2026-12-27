/** @jest-environment jsdom */

import { act, createElement } from "react";
import { beforeEach, expect, it, jest } from "@jest/globals";
import { createRoot } from "react-dom/client";
import type { UpdateSettingsRequest } from "@workspace/calendar-core";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mockUpdate = jest.fn<(data: UpdateSettingsRequest) => Promise<void>>();
const mockReset = jest.fn<() => Promise<void>>();
const mockError = jest.fn();
// This page loaded before the phone switched compact view and week numbers on.
const mockLoaded = { timeFormat: "24h", compactView: false, showWeekNumbers: false };
jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
jest.mock("@workspace/ui/lib/toast", () => ({ toast: { error: (text: string) => mockError(text) } }));
jest.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));
jest.mock("@/hooks/use-settings", () => ({
  useSettings: () => ({ settings: mockLoaded, loading: false, updateSettings: mockUpdate, resetSettings: mockReset }),
}));
jest.mock("@/hooks/use-event-trash", () => ({ useEventTrash: () => ({ trash: { data: [] } }) }));
jest.mock("@/hooks/use-lists", () => ({ useListsHref: () => null }));
jest.mock("@/hooks/use-linked-auth-accounts", () => ({ useLinkedAuthAccounts: () => ({ data: [] }) }));
jest.mock("@/components/calendar-data-provider", () => ({ useSharedCalendarData: () => ({ calendars: [] }) }));
jest.mock("@/lib/auth-client", () => ({ authClient: {}, useSession: () => ({ data: null, isPending: false }) }));
jest.mock("@/lib/auth-local-state", () => ({}));
jest.mock("@/lib/calendar-api-service", () => ({ calendarApiService: {} }));
jest.mock("@/lib/e2ee-api-service", () => ({ e2eeApiService: {} }));
jest.mock("@/lib/e2ee-crypto", () => ({}));
jest.mock("@/lib/e2ee-payloads", () => ({}));
jest.mock("@/lib/e2ee-storage", () => ({}));
jest.mock("@workspace/logger", () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

import { useCommandPaletteController } from "@/components/command-palette/use-command-palette-controller";

type Palette = ReturnType<typeof useCommandPaletteController>;

const onOpenChange = jest.fn();

/** Does each step with the settings as they show after the one before it. */
async function inSettings(...steps: ((palette: Palette) => unknown)[]) {
  const seen: { palette?: Palette } = {};
  function Probe() {
    seen.palette = useCommandPaletteController({ open: true, onOpenChange, initialView: "main", beside: true });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  for (const step of steps) await act(async () => void (seen.palette && step(seen.palette)));
  await act(async () => root.unmount());
}

beforeEach(() => {
  jest.clearAllMocks();
});

it("saves only the changed setting, so what another device switched on stays on", async () => {
  mockUpdate.mockResolvedValue(undefined);
  await inSettings((palette) => palette.updateSetting("timeFormat", "12h"));
  expect(mockUpdate.mock.calls).toEqual([[{ timeFormat: "12h" }]]);
  expect(mockError).not.toHaveBeenCalled();
});

it("saves a second change made while the first is still being saved", async () => {
  mockUpdate.mockReturnValue(new Promise(() => {}));
  await inSettings(
    (palette) => palette.updateSetting("defaultView", "month"),
    (palette) => palette.updateSetting("weekStartDay", 7),
  );
  expect(mockUpdate.mock.calls).toEqual([[{ defaultView: "month" }], [{ weekStartDay: 7 }]]);
});

it("says when a setting or a reset was not saved", async () => {
  mockUpdate.mockRejectedValue(new Error("offline"));
  await inSettings((palette) => palette.updateSetting("timeFormat", "12h"));
  expect(mockError).toHaveBeenLastCalledWith("Setting not saved. Check your connection and try again.");

  mockReset.mockRejectedValue(new Error("offline"));
  await inSettings((palette) => palette.handleReset());
  expect(mockError).toHaveBeenLastCalledWith("Settings not reset. Check your connection and try again.");
  expect(onOpenChange).not.toHaveBeenCalled();
});
