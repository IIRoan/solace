/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useMutation } from "@tanstack/react-query";
import { AccountSettingsContent } from "./AccountSettingsContent";

type AlertButton = { text: string; onPress?: () => void };
const mockAlert = jest.fn<void, [string, string, AlertButton[]]>();
const mockSignOut = jest.fn(async () => undefined);
const mockSignOutElsewhere = jest.fn();
const mockNavigate = jest.fn<void, [string]>();
let mockInSheet = true;

jest.mock("react-native", () => ({
  Alert: { alert: (...args: Parameters<typeof mockAlert>) => mockAlert(...args) },
}));
jest.mock("@workspace/native-core/lib/push-notifications", () => ({}));
jest.mock("@workspace/native-core/components/settings/SettingsPage", () => ({
  SettingsPage: ({ children }: { children?: ReactNode }) => <main>{children}</main>,
  useInSettingsSheet: () => mockInSheet,
  useSettingsNavigator: () => mockNavigate,
}));
jest.mock("./DeleteAccountContent", () => ({
  DeleteAccountContent: ({ onClose }: { onClose?: () => void }) => (
    <button data-testid="delete-account-page" onClick={onClose} />
  ),
}));
jest.mock("@workspace/native-core/components/settings/SettingsAccountForms", () => ({ SettingsPasswordForm: () => null }));
jest.mock("@workspace/native-core/components/IdentityAvatar", () => ({ IdentityAvatar: () => null }));
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    SheetGroup: Pass,
    SheetScroll: Pass,
    SheetSection: Pass,
    SheetItem: ({ testID, onPress }: { testID?: string; onPress?: () => void }) => (
      <button data-testid={testID} onClick={onPress} />
    ),
  };
});
jest.mock("@workspace/native-core/lib/auth-client", () => ({ authClient: {} }));
jest.mock("@workspace/native-core/lib/api", () => ({ calendarApiService: {} }));
jest.mock("@workspace/native-core/lib/profile-picture", () => ({ pickProfilePicture: jest.fn() }));
jest.mock("@workspace/native-core/lib/native-e2ee-provider", () => ({ rememberDeviceEnvelopeSalt: jest.fn() }));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({
  useAuth: () => ({ user: { email: "ada@solace.test" }, signOut: mockSignOut, refreshUser: jest.fn() }),
}));
jest.mock("@workspace/native-core/providers/E2eeProvider", () => ({ useE2ee: () => ({}) }));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock("@workspace/native-core/hooks/use-native-user-settings", () => ({
  useNativeUserSettings: () => ({ resetSettingsMutation: { isPending: false } }),
}));
jest.mock("@workspace/native-core/hooks/use-sign-out-elsewhere", () => ({
  useSignOutElsewhere: () => ({ mutate: mockSignOutElsewhere, isPending: false }),
}));
jest.mock("@workspace/native-core/hooks/use-linked-auth-accounts", () => ({ useLinkedAuthAccounts: () => ({ data: [] }) }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("warns before signing out only while a change is still being saved", async () => {
  const client = new QueryClient();
  const container = document.createElement("div");
  const root = createRoot(container);
  let save: () => void = () => undefined;
  function Change() {
    const { mutate } = useMutation({
      mutationFn: () => new Promise<void>((resolve) => { save = resolve; }),
    });
    return <button name="change" onClick={() => mutate()} />;
  }
  const press = (selector: string) =>
    act(async () => container.querySelector<HTMLButtonElement>(selector)?.click());
  const signOutText = async () => {
    await press("[data-testid=account-action-sign-out]");
    return mockAlert.mock.calls.at(-1)?.[1];
  };
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Change />
          <AccountSettingsContent />
        </QueryClientProvider>,
      ),
    );
    expect(await signOutText()).toBe("End this session on this device.");
    await press("[name=change]");
    expect(await signOutText()).toContain("aren't saved or sent yet");
    expect(mockSignOut).not.toHaveBeenCalled();
    await act(async () => save());
    expect(await signOutText()).toBe("End this session on this device.");
    await act(async () => mockAlert.mock.calls.at(-1)?.[2].find(({ text }) => text === "Sign Out")?.onPress?.());
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    client.clear();
  }
});

it("ends the other sessions only after the person confirms, and keeps this one", async () => {
  const client = new QueryClient();
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <AccountSettingsContent />
        </QueryClientProvider>,
      ),
    );
    mockSignOut.mockClear();
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>("[data-testid=account-action-sign-out-elsewhere]")
        ?.click(),
    );
    expect(mockSignOutElsewhere).not.toHaveBeenCalled();
    const [title, , buttons] = mockAlert.mock.calls.at(-1) ?? [];
    expect(title).toBe("Sign out everywhere else?");
    buttons?.find(({ text }) => text === "Sign Out")?.onPress?.();
    expect(mockSignOutElsewhere).toHaveBeenCalledTimes(1);
    expect(mockSignOut).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    client.clear();
  }
});

it("opens the page that asks for the password, in the drawer or in place on a settings route", async () => {
  const client = new QueryClient();
  const container = document.createElement("div");
  const root = createRoot(container);
  const element = (testID: string) =>
    container.querySelector<HTMLButtonElement>(`[data-testid=${testID}]`);
  const render = () =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <AccountSettingsContent />
        </QueryClientProvider>,
      ),
    );
  const press = (testID: string) => act(async () => element(testID)?.click());
  try {
    await render();
    await press("account-action-delete-account");
    expect(mockNavigate).toHaveBeenCalledWith("/settings/delete-account");
    expect(element("delete-account-page")).toBeNull();
    mockInSheet = false;
    await render();
    await press("account-action-delete-account");
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(element("delete-account-page")).not.toBeNull();
    await press("delete-account-page");
    expect(element("account-action-delete-account")).not.toBeNull();
  } finally {
    mockInSheet = true;
    act(() => root.unmount());
    client.clear();
  }
});
