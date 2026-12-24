/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import { MailSecuritySettingsContent } from "./MailSecuritySettingsContent";

const mockVault = jest.fn<Promise<{ decryptionKeys: string[] }>, []>();
let mockPress: (() => void) | undefined;
const mockToast = jest.fn();
const mockCheck = jest.fn();

jest.mock("@workspace/calendar-client", () => ({
  checkOlderKeyUse: (input: unknown) => mockCheck(input),
}));
jest.mock("@workspace/native-core/components/settings/sections/SecuritySettingsContent", () => ({
  SecuritySettingsContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => ({
  SheetGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SheetSwitchItem: () => null,
  SheetItem: ({ label, onPress }: { label: string; onPress: () => void }) => {
    mockPress = onPress;
    return <p>{label}</p>;
  },
  SheetSection: ({ title, footer, children }: { title: string; footer?: string; children: ReactNode }) => (
    <section>
      <h2>{title}</h2>
      {children}
      <footer>{footer}</footer>
    </section>
  ),
}));
jest.mock("@workspace/native-core/lib/api", () => ({ calendarApiService: {}, mailApiService: {} }));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({
  useToast: () => ({ toast: mockToast }),
}));
jest.mock("@/hooks/use-mail-settings", () => ({
  useMailComposeSettings: () => ({ settings: {}, isLoaded: true, updateSettings: jest.fn() }),
}));
jest.mock("@/lib/mail/mail-crypto", () => ({
  ensureVaultLoaded: () => mockVault(),
  readKeyUse: jest.fn(),
}));
jest.mock("@/lib/mail/mail-trust", () => ({ holdsRetiredAccountKey: () => false }));
jest.mock("@/lib/mail/use-mail", () => ({ useMailRuntime: () => ({ data: { client: {}, session: {} } }) }));

const count = { total: 3, older: 0, unknown: 0 };
let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  mockPress = undefined;
  jest.clearAllMocks();
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));

const press = () =>
  act(async () => {
    mockPress?.();
    // Query results reach the screen a few tasks later.
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

const render = () =>
  act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MailSecuritySettingsContent />
      </QueryClientProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

it("offers the check only to an account that holds an earlier key, and shows its totals", async () => {
  mockVault.mockResolvedValueOnce({ decryptionKeys: ["current"] });
  await render();
  expect(container.textContent).not.toContain("Older encryption keys");
  act(() => root.unmount());

  root = createRoot(container);
  // The page can open before the vault does, and then shows the row without being opened again.
  let open: (vault: { decryptionKeys: string[] }) => void = () => undefined;
  mockVault.mockReturnValueOnce(new Promise((resolve) => { open = resolve; }));
  await render();
  expect(container.textContent).not.toContain("Older encryption keys");
  await act(async () => {
    open({ decryptionKeys: ["current", "earlier"] });
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(container.textContent).toContain("Older encryption keys");
  mockCheck.mockResolvedValueOnce({
    messages: { ...count, older: 2, complete: true },
    folders: count,
    saved: count,
  });
  await press();
  expect(container.textContent).toContain("Still need an earlier key: 2 messages.");

  mockCheck.mockRejectedValueOnce(new Error("offline"));
  await press();
  expect(mockToast).toHaveBeenCalledWith("The check could not finish. Try again.", "error");
});
