/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import type { UserSettings } from "@workspace/calendar-core";
import { GeneralSettings } from "@/components/settings/general-settings";
import { SettingsBackButton, SettingsDialog } from "@/components/settings/settings-dialog";
import { SettingsPanes } from "@/components/settings/settings-panes";
import { createInitialMailChromeState } from "@/components/mail/mail-command-palette-ui-state";

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
const mockSetTheme = jest.fn();
jest.mock("next-themes", () => ({ useTheme: () => ({ theme: "system", setTheme: mockSetTheme }) }));
jest.mock("@/components/command-palette/account-settings-profile-section", () => ({
  AccountProfileSection: () => null,
}));
jest.mock("@/components/settings/settings-confirm-toast", () => ({ confirmActionToast: jest.fn() }));

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("keeps the theme local and writes the two calendar preferences independently", () => {
  const updateSetting = jest.fn();
  const settings = { showWeekNumbers: false, compactView: true, timeFormat: "24h" } as UserSettings;
  act(() => root.render(
    <GeneralSettings localSettings={settings} updateSetting={updateSetting} goBack={jest.fn()} />,
  ));
  const radios = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
  expect(radios.map((radio) => radio.value)).toEqual(["light", "dark", "system"]);
  expect(radios[2]?.checked).toBe(true);
  act(() => radios[1]?.click());
  expect(mockSetTheme).toHaveBeenCalledWith("dark");
  expect(updateSetting).not.toHaveBeenCalled();
  const switches = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="switch"]'));
  expect(switches.map((toggle) => toggle.getAttribute("aria-checked"))).toEqual(["false", "true"]);
  act(() => switches.forEach((toggle) => toggle.click()));
  expect(updateSetting.mock.calls).toEqual([["showWeekNumbers", true], ["compactView", false]]);
});

it.each(["Calendar", "Mail"] as const)("returns to %s by button or Escape", async (app) => {
  const change = jest.fn();
  await act(async () => root.render(
    <SettingsDialog open onOpenChange={change} title="Settings">
      <SettingsBackButton app={app} onClose={() => change(false)} />
    </SettingsDialog>,
  ));
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.getAttribute("data-variant")).toBe("fullscreen");
  const button = dialog?.querySelector("button");
  expect(button?.textContent).toBe(app);
  act(() => button?.click());
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(change.mock.calls).toEqual([[false], [false]]);
});

it("shows a direct Mail destination on phones and keeps navigation beside it on desktop", () => {
  const state = createInitialMailChromeState("labels");
  const render = (beside: boolean, depth: number) => act(() => root.render(
    <SettingsPanes
      beside={beside}
      depth={depth}
      list={<span>Navigation</span>}
      detail={<span>Labels</span>}
      detailKey="labels"
      detailRef={null}
    />,
  ));
  render(false, state.navHistory.length);
  expect(container.textContent).toBe("Labels");
  render(false, 1);
  expect(container.textContent).toBe("Navigation");
  render(true, 1);
  expect(container.textContent).toBe("NavigationLabels");
  expect(container.querySelector("[data-palette-detail]")?.textContent).toBe("Labels");
});
