/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { VacationReplySettingsContent } from "./VacationReplySettingsContent";

const stored = { isEnabled: false, fromDate: null, toDate: null, subject: "Away", textBody: "", htmlBody: null };
let mockVacation = { loading: false, supported: true, loadError: null, response: stored, save: jest.fn(), saving: false };

jest.mock("@/hooks/use-mail-vacation-response", () => ({ useMailVacationResponse: () => mockVacation }));
jest.mock("@workspace/native-core/hooks/use-user-timezone", () => ({ useUserTimezone: () => "Europe/Amsterdam" }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({ theme: jest.requireActual("@workspace/design-tokens").nativeMailLightTheme }),
}));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock("@workspace/native-core/components/settings/SettingsPage", () => ({
  SettingsPage: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
jest.mock("react-native", () => ({
  StyleSheet: { create: (styles: unknown) => styles },
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    SheetScroll: Box,
    SheetSection: Box,
    SheetGroup: Box,
    SheetCenteredState: () => null,
    SheetButton: () => null,
    SheetSwitchItem: ({ value, onValueChange }: { value: boolean; onValueChange: (value: boolean) => void }) => (
      <input type="checkbox" checked={value} onChange={(event) => onValueChange(event.target.checked)} />
    ),
    SheetTextField: ({ value, onChangeText, accessibilityLabel }: { value: string; onChangeText: (value: string) => void; accessibilityLabel: string }) => (
      <input aria-label={accessibilityLabel} value={value} onChange={(event) => onChangeText(event.target.value)} />
    ),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("keeps what was typed when the stored reply is read again", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const field = (label: string) => container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  const enabled = () => container.querySelector<HTMLInputElement>('input[type="checkbox"]');
  act(() => root.render(<VacationReplySettingsContent />));
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field("Message"), "Away until Monday");
    field("Message")?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => enabled()?.click());

  mockVacation = { ...mockVacation, response: { ...stored, subject: "Changed on the web" } };
  act(() => root.render(<VacationReplySettingsContent />));
  expect([field("Message")?.value, enabled()?.checked, field("Subject")?.value]).toEqual([
    "Away until Monday",
    true,
    "Changed on the web",
  ]);
  act(() => root.unmount());
});
