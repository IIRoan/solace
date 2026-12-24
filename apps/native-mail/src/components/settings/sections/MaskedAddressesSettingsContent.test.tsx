/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { MaskedAddress } from "@workspace/calendar-core";
import { MASKED_ADDRESS_PREFIX, NEW_MASKED_ADDRESS_PAGE } from "@/lib/mail/mail-settings-pages";
import { MaskedAddressesSettingsContent, MaskedAddressPage } from "./MaskedAddressesSettingsContent";

const mockToast = jest.fn();
const mockNavigate = jest.fn();
const mockBack = jest.fn();
const mockCopy = jest.fn(async (_text: string) => true);
let mockConfirm: (() => void) | undefined;
const mockTyping = new Map<string, (text: string) => void>();
let mockState: Record<string, unknown>;

jest.mock("react-native", () => ({
  Alert: { alert: (_title: string, _detail: string, buttons: { style: string; onPress?: () => void }[]) => { mockConfirm = buttons.find(({ style }) => style === "destructive")?.onPress; } },
  StyleSheet: { create: (styles: object) => styles },
}));
jest.mock("expo-clipboard", () => ({ setStringAsync: (text: string) => mockCopy(text) }));
jest.mock("@/hooks/use-masked-addresses", () => ({ useMaskedAddresses: () => mockState }));
jest.mock("@workspace/native-core/components/settings/SettingsPage", () => ({
  SettingsPage: ({ children }: { children?: ReactNode }) => <main>{children}</main>,
  useSettingsBack: () => mockBack,
  useSettingsNavigator: () => mockNavigate,
}));
jest.mock("@workspace/native-core/components/sheet/SheetPageStack", () => ({
  SheetSubPage: ({ title, children }: { title: string; children?: ReactNode }) => <main aria-label={title}>{children}</main>,
}));
jest.mock("@workspace/native-core/components/ui/LoadError", () => ({
  LoadError: ({ title, onRetry }: { title: string; onRetry: () => void }) => <button type="button" onClick={onRetry}>{title}</button>,
}));
jest.mock("@workspace/native-core/hooks/use-user-timezone", () => ({ useUserTimezone: () => "Europe/Amsterdam" }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({ theme: jest.requireActual<typeof import("@workspace/design-tokens")>("@workspace/design-tokens").nativeMailLightTheme }),
}));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: mockToast }) }));
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => {
  const Box = ({ footer, children }: { footer?: string; children?: ReactNode }) => <div>{children}{footer}</div>;
  const Button = ({ label, detail, onPress }: { label: string; detail?: string; onPress: () => void }) => <button type="button" onClick={onPress}>{[label, detail].filter(Boolean).join("|")}</button>;
  return {
    SheetGroup: Box,
    SheetScroll: Box,
    SheetSection: Box,
    SheetItem: Button,
    SheetButton: Button,
    SheetMessage: ({ text }: { text: string }) => <p>{text}</p>,
    SheetCenteredState: ({ message }: { message: string }) => <p>{message}</p>,
    SheetSwitchItem: ({ label, value, disabled, onValueChange }: { label: string; value: boolean; disabled?: boolean; onValueChange: (value: boolean) => void }) => (
      <button type="button" role="switch" aria-checked={value} disabled={disabled} onClick={() => onValueChange(!value)}>{label}</button>
    ),
    SheetTextField: ({ value, accessibilityLabel = "", onChangeText }: { value: string; accessibilityLabel?: string; onChangeText: (text: string) => void }) => {
      mockTyping.set(accessibilityLabel, onChangeText);
      return <output aria-label={accessibilityLabel}>{value}</output>;
    },
  };
});

const shop: MaskedAddress = {
  id: "m1",
  email: "abc.def@solace.test",
  enabled: true,
  expiresAt: null,
  details: { label: "Shop", note: "Orders" },
};
const now = Date.parse("2026-12-10T10:00:00Z");
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  jest.clearAllMocks();
  mockState = {
    addresses: [shop],
    now,
    loading: false,
    loadFailed: false,
    retry: jest.fn(),
    create: jest.fn(async () => "m1"),
    setEnabled: jest.fn(async () => undefined),
    updateDetails: jest.fn(async () => undefined),
    remove: jest.fn(async () => undefined),
  };
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));

const render = (node: ReactNode) => act(() => root.render(node));
const press = (label: string) =>
  act(async () => Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.startsWith(label))?.click());

it("lists addresses and opens one, and offers to try again when they failed to load", async () => {
  render(<MaskedAddressesSettingsContent />);
  expect(container.querySelector("button")?.textContent).toBe("Shop|On\nabc.def@solace.test");
  await press("Shop");
  expect(mockNavigate).toHaveBeenCalledWith(`${MASKED_ADDRESS_PREFIX}m1`);
  mockState = { ...mockState, loadFailed: true };
  render(<MaskedAddressesSettingsContent />);
  await press("Couldn't load");
  expect(mockState.retry).toHaveBeenCalledTimes(1);
});

it("makes an address with an expiry and then shows it ready to copy", async () => {
  render(<MaskedAddressPage pageId={NEW_MASKED_ADDRESS_PAGE} />);
  act(() => mockTyping.get("Label")?.("Books"));
  await press("In 7 days");
  await press("Create address");
  expect(mockState.create).toHaveBeenCalledWith({ id: expect.stringMatching(/^[0-9a-f]{32}$/), label: "Books", note: "", expiry: "week" });
  await press("abc.def@solace.test");
  expect(mockCopy).toHaveBeenCalledWith("abc.def@solace.test");
});

it("says a new address exists when the list can't be read again", async () => {
  mockState = { ...mockState, addresses: [], outdated: true };
  render(<MaskedAddressPage pageId={NEW_MASKED_ADDRESS_PAGE} />);
  await press("Create address");
  await press("Your address was created, but it couldn't be loaded");
  expect(mockState.retry).toHaveBeenCalledTimes(1);
});

it("names the limit and keeps the form when the server allows no more addresses", async () => {
  mockState.create = jest.fn(async () => { throw { error: "Conflict", message: "Too many", statusCode: 409, code: "MASKED_ADDRESS_LIMIT" }; });
  render(<MaskedAddressPage pageId={NEW_MASKED_ADDRESS_PAGE} />);
  act(() => mockTyping.get("Label")?.("Books"));
  await press("Create address");
  expect(mockToast).toHaveBeenCalledWith(expect.stringContaining("reached the limit"), "error");
  expect(container.querySelector('output[aria-label="Label"]')?.textContent).toBe("Books");
});

it("turns an address off, saves its label and deletes it only once confirmed", async () => {
  render(<MaskedAddressPage pageId={`${MASKED_ADDRESS_PREFIX}m1`} />);
  await press("Receive mail");
  expect(mockState.setEnabled).toHaveBeenCalledWith({ id: "m1", enabled: false });
  act(() => mockTyping.get("Label")?.("x".repeat(81)));
  await press("Save");
  expect(mockState.updateDetails).not.toHaveBeenCalled();
  expect(container.querySelector("p")?.textContent).toBe("Use 80 characters or fewer.");
  act(() => mockTyping.get("Label")?.("Bookshop"));
  await press("Save");
  expect(mockState.updateDetails).toHaveBeenCalledWith({ address: shop, draft: { label: "Bookshop", note: "Orders" } });
  await press("Delete address");
  expect(mockState.remove).not.toHaveBeenCalled();
  await act(async () => mockConfirm?.());
  expect(mockState.remove).toHaveBeenCalledWith("m1");
  expect(mockBack).toHaveBeenCalledTimes(2);
});

it("tells an edit from what another device stored since, even once the list was read again", async () => {
  render(<MaskedAddressPage pageId={`${MASKED_ADDRESS_PREFIX}m1`} />);
  mockState = { ...mockState, addresses: [{ ...shop, details: { label: "Shop", note: "Returns" } }] };
  render(<MaskedAddressPage pageId={`${MASKED_ADDRESS_PREFIX}m1`} />);
  act(() => mockTyping.get("Label")?.("Bookshop"));
  await press("Save");
  expect(mockState.updateDetails).toHaveBeenCalledWith({ address: shop, draft: { label: "Bookshop", note: "Orders" } });
});

it("cannot turn an expired address on, or edit a label this device can't open", () => {
  mockState.addresses = [{ ...shop, expiresAt: "2026-12-02T10:00:00Z", details: null }];
  render(<MaskedAddressPage pageId={`${MASKED_ADDRESS_PREFIX}m1`} />);
  const receives = container.querySelector<HTMLButtonElement>('[role="switch"]');
  expect(receives?.disabled).toBe(true);
  expect(receives?.getAttribute("aria-checked")).toBe("false");
  expect(container.querySelector("output")).toBeNull();
  expect(container.textContent).toContain("can't be opened on this device");
});
