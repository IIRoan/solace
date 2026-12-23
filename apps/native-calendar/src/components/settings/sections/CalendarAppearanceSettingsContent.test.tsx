/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { filterAccountSheetSearchEntries } from "@workspace/native-core/lib/account-sheet-model";
import { CALENDAR_SETTINGS_SEARCH_ENTRIES } from "@/lib/settings-search-entries";
import { CalendarAppearanceSettingsContent } from "./CalendarAppearanceSettingsContent";

const mockUpdateSetting = jest.fn();
let mockSettings: { showWeekNumbers: boolean; compactView: boolean } | undefined;

jest.mock("@expo/vector-icons", () => ({ Feather: () => null }));
jest.mock("@workspace/native-core/hooks/use-native-user-settings", () => ({
  useNativeUserSettings: () => ({
    settings: mockSettings,
    pendingKeys: new Set(),
    updateSetting: mockUpdateSetting,
  }),
}));
jest.mock(
  "@workspace/native-core/components/settings/sections/AppearanceSettingsContent",
  () => ({ AppearanceSettingsContent: ({ children }: { children?: ReactNode }) => <>{children}</> }),
);
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => {
  const Slot = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    SheetGroup: Slot,
    SheetSection: Slot,
    SheetItem: () => null,
    SheetSwitchItem: ({
      label,
      value,
      disabled,
      onValueChange,
    }: {
      label: string;
      value: boolean;
      disabled: boolean;
      onValueChange: (value: boolean) => void;
    }) => (
      <button role="switch" aria-checked={value} disabled={disabled} onClick={() => onValueChange(!value)}>
        {label}
      </button>
    ),
  };
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.clearAllMocks();
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => act(() => root.unmount()));

const switches = () => Array.from(container.querySelectorAll<HTMLButtonElement>("[role=switch]"));

it("switches week numbers and compact view one setting at a time", () => {
  mockSettings = { showWeekNumbers: false, compactView: true };
  act(() => root.render(<CalendarAppearanceSettingsContent />));

  expect(switches().map((item) => [item.textContent, item.getAttribute("aria-checked")])).toEqual([
    ["Show week numbers", "false"],
    ["Compact view", "true"],
  ]);
  act(() => switches().forEach((item) => item.click()));
  expect(mockUpdateSetting.mock.calls).toEqual([
    [{ showWeekNumbers: true }],
    [{ compactView: false }],
  ]);
});

it("offers no switch to press before the account's settings are open", () => {
  mockSettings = undefined;
  act(() => root.render(<CalendarAppearanceSettingsContent />));
  expect(switches().every((item) => item.disabled)).toBe(true);
});

it.each([
  ["week number", "Show week numbers"],
  ["compact", "Compact view"],
  ["dense", "Compact view"],
])("finds the setting when searching for %s", (query, label) => {
  expect(filterAccountSheetSearchEntries(CALENDAR_SETTINGS_SEARCH_ENTRIES, query)).toEqual([
    expect.objectContaining({ pageId: "appearance", label }),
  ]);
});
