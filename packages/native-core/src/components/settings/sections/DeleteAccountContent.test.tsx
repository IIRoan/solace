/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { webcrypto } from "node:crypto";
import { DELETE_ACCOUNT_NOTICE } from "@workspace/calendar-core/product-info";
import { createE2eeModule, type CryptoProvider } from "@workspace/e2ee";
import { DeleteAccountContent } from "./DeleteAccountContent";

// Node's WebCrypto matches the provider at runtime; only the DOM-shaped declarations differ.
const mockCrypto = webcrypto as unknown as CryptoProvider;
const mockDeleteAccount = jest.fn();
const mockSignOut = jest.fn(async (_notice?: string): Promise<void> => undefined);
const mockForgetStoredDevice = jest.fn(async (): Promise<void> => undefined);
const mockSheetLock = jest.fn<void, [boolean]>();
const mockPreventRemove = jest.fn<void, [boolean]>();
const mockClear = jest.fn();
const mockBack = jest.fn();
const mockToast = jest.fn();

jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ clear: mockClear }),
}));
jest.mock("expo-router", () => ({
  usePreventRemove: (locked: boolean) => mockPreventRemove(locked),
}));
jest.mock("@workspace/native-core/components/BottomSheet", () => ({
  useSheetLock: (locked: boolean) => mockSheetLock(locked),
}));
jest.mock("@workspace/native-core/lib/native-crypto-provider", () => ({
  createNativeCryptoProvider: () => mockCrypto,
}));
jest.mock("@workspace/native-core/lib/native-e2ee-provider", () => ({
  forgetStoredDevice: () => mockForgetStoredDevice(),
}));
jest.mock("@workspace/native-core/lib/api", () => ({
  calendarApiService: {
    deleteAccount: (userId: string, request: unknown) => mockDeleteAccount(userId, request),
  },
}));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "user-1", email: "ada@solace.test" }, signOut: mockSignOut }),
}));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({
  useToast: () => ({ toast: mockToast }),
}));
jest.mock("@workspace/native-core/components/settings/SettingsPage", () => ({
  SettingsPage: ({ children, onBack }: { children?: ReactNode; onBack?: () => void }) => (
    <main>
      <button type="button" aria-label="Back" onClick={onBack} />
      {children}
    </main>
  ),
  useSettingsBack: () => mockBack,
}));
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    SheetGroup: Pass,
    SheetScroll: Pass,
    SheetSection: Pass,
    SheetMessage: ({ text, tone }: { text: string; tone?: string }) => (
      <p role={tone === "destructive" ? "alert" : undefined}>{text}</p>
    ),
    SheetButton: ({
      label,
      onPress,
      pending,
      disabled,
    }: {
      label: string;
      onPress: () => void;
      pending?: boolean;
      disabled?: boolean;
    }) => (
      <button type="button" aria-label={label} disabled={pending || disabled} onClick={onPress} />
    ),
    SheetTextField: ({
      accessibilityLabel,
      secureTextEntry,
      value,
      onChangeText,
      onSubmitEditing,
      returnKeyType,
    }: {
      accessibilityLabel: string;
      secureTextEntry?: boolean;
      value: string;
      onChangeText: (value: string) => void;
      onSubmitEditing?: () => void;
      returnKeyType?: string;
    }) => (
      <input
        type={secureTextEntry ? "password" : "text"}
        aria-label={accessibilityLabel}
        value={value}
        enterKeyHint={returnKeyType === "done" ? "done" : undefined}
        onChange={(event) => onChangeText(event.target.value)}
        onKeyDown={(event) => event.key === "Enter" && onSubmitEditing?.()}
      />
    ),
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let container: HTMLDivElement;

const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
const alertText = () => container.querySelector('[role="alert"]')?.textContent;

function typePassword(value: string) {
  const input = container.querySelector<HTMLInputElement>('input[type="password"]');
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setValue?.call(input, value);
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Deriving the auth key runs real PBKDF2, which takes a few ticks. */
async function waitFor(done: () => boolean) {
  for (let attempt = 0; attempt < 300 && !done(); attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<DeleteAccountContent />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("says what is lost and asks for the password before it does anything", () => {
  expect(container.textContent).toContain(DELETE_ACCOUNT_NOTICE);
  act(() => button("Delete account")?.click());
  expect(alertText()).toBe("Enter your password.");
  expect(mockDeleteAccount).not.toHaveBeenCalled();
  act(() => button("Cancel")?.click());
  expect(mockBack).toHaveBeenCalled();
});

it("sends the derived auth key, never the password, then clears the session", async () => {
  mockDeleteAccount.mockResolvedValue({ confirmed: true });
  typePassword("synthetic password");
  act(() => button("Delete account")?.click());
  expect(button("Delete account")?.disabled).toBe(true);
  await waitFor(() => mockSignOut.mock.calls.length > 0);
  expect(mockDeleteAccount).toHaveBeenCalledWith("user-1", {
    currentPassword: await createE2eeModule(mockCrypto).deriveAuthKey(
      "synthetic password",
      "ada@solace.test",
    ),
  });
  expect(mockClear).toHaveBeenCalled();
  expect(mockSignOut).toHaveBeenCalledWith();
  expect(mockForgetStoredDevice.mock.invocationCallOrder[0]).toBeLessThan(
    mockSignOut.mock.invocationCallOrder[0] ?? 0,
  );
  expect(mockToast.mock.calls).toEqual([["Your account is deleted."]]);
});

it("keeps the account and the page open when the password is wrong", async () => {
  mockDeleteAccount.mockRejectedValue(new Error("Incorrect password"));
  typePassword("wrong password");
  act(() => button("Delete account")?.click());
  await waitFor(() => alertText() !== undefined);
  expect(alertText()).toBe("Incorrect password");
  expect(button("Delete account")?.disabled).toBe(false);
  expect(mockClear).not.toHaveBeenCalled();
  expect(mockSignOut).not.toHaveBeenCalled();
  expect(mockForgetStoredDevice).not.toHaveBeenCalled();
});

it("cannot be left while the request runs, so a refusal is always shown", async () => {
  let refuse: (reason: Error) => void = () => undefined;
  mockDeleteAccount.mockImplementation(
    () => new Promise((_resolve, reject) => (refuse = reject)),
  );
  typePassword("wrong password");
  expect(mockSheetLock).toHaveBeenLastCalledWith(false);
  act(() => button("Delete account")?.click());
  expect(mockSheetLock).toHaveBeenLastCalledWith(true);
  expect(button("Cancel")?.disabled).toBe(true);
  act(() => button("Back")?.click());
  expect(mockBack).not.toHaveBeenCalled();
  await waitFor(() => mockDeleteAccount.mock.calls.length > 0);
  await act(async () => refuse(new Error("Incorrect password")));
  expect(alertText()).toBe("Incorrect password");
  expect(mockSheetLock).toHaveBeenLastCalledWith(false);
  expect(button("Cancel")?.disabled).toBe(false);
  act(() => button("Back")?.click());
  expect(mockBack).toHaveBeenCalledTimes(1);
});

it("blocks a settings route from being left too, until the account is deleted", async () => {
  const onClose = jest.fn();
  let confirm: (answer: { confirmed: boolean }) => void = () => undefined;
  let signedOut: () => void = () => undefined;
  mockDeleteAccount.mockImplementation(() => new Promise((resolve) => (confirm = resolve)));
  mockSignOut.mockImplementationOnce(() => new Promise<void>((resolve) => (signedOut = resolve)));
  expect(mockPreventRemove).not.toHaveBeenCalled();
  act(() => root.render(<DeleteAccountContent onClose={onClose} />));
  typePassword("synthetic password");
  act(() => button("Delete account")?.click());
  expect(mockPreventRemove).toHaveBeenLastCalledWith(true);
  act(() => button("Back")?.click());
  expect(onClose).not.toHaveBeenCalled();
  await waitFor(() => mockDeleteAccount.mock.calls.length > 0);
  await act(async () => confirm({ confirmed: true }));
  // Signing out replaces this route, which a lock would refuse.
  expect(mockSignOut).toHaveBeenCalled();
  expect(mockPreventRemove).toHaveBeenLastCalledWith(false);
  expect(button("Delete account")?.disabled).toBe(true);
  // A toast shown before the session ends goes with it.
  expect(mockToast).not.toHaveBeenCalled();
  await act(async () => signedOut());
  expect(mockToast).toHaveBeenCalledWith("Your account is deleted.");
});

it.each([mockSignOut, mockForgetStoredDevice])("says that data may be left on the device when clearing it failed", async (step) => {
  mockDeleteAccount.mockResolvedValue({ confirmed: true });
  step.mockRejectedValueOnce(new Error("Keychain unavailable"));
  typePassword("synthetic password");
  act(() => button("Delete account")?.click());
  await waitFor(() => mockToast.mock.calls.length > 0);
  expect(mockToast.mock.calls).toEqual([
    [
      "Your account is deleted. Some data may still be on this device. Email support@solace.onl for help removing it.",
      "error",
    ],
  ]);
  expect(mockSignOut).toHaveBeenCalledTimes(1);
  expect(alertText()).toBeUndefined();
});

it("never presents an ended session as a deletion, and keeps a key the account may still need", async () => {
  mockDeleteAccount.mockResolvedValue({ confirmed: false });
  typePassword("synthetic password");
  act(() => button("Delete account")?.click());
  await waitFor(() => mockSignOut.mock.calls.length > 0);
  expect(mockSignOut).toHaveBeenCalledWith(
    "Your session ended before Solace could confirm the deletion. Sign in to check.",
  );
  expect(mockToast).not.toHaveBeenCalled();
  expect(mockForgetStoredDevice).not.toHaveBeenCalled();
  expect(alertText()).toBeUndefined();
});

it("submits from the keyboard's done key exactly as the button does", async () => {
  mockDeleteAccount.mockImplementation(() => new Promise(() => undefined));
  const input = container.querySelector<HTMLInputElement>('input[type="password"]');
  const pressDone = () =>
    act(() => {
      input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  expect(input?.getAttribute("enterkeyhint")).toBe("done");
  pressDone();
  expect(alertText()).toBe("Enter your password.");
  typePassword("synthetic password");
  pressDone();
  pressDone();
  await waitFor(() => mockDeleteAccount.mock.calls.length > 0);
  // A second derivation would finish right after the first.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
  expect(mockDeleteAccount).toHaveBeenCalledTimes(1);
});
