/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SignInScreen } from "./SignInScreen";
import { SignUpScreen } from "./SignUpScreen";

const mockAnnounce = jest.fn<void, [string]>();
let mockInvite: { status: string; reason?: string };
const mockSignIn = jest.fn(async () => {
  throw new Error("That password is not right.");
});

const mockSignUp = jest.fn(async () => undefined);
const mockCheckEmail = jest.fn(async (email: string) => ({
  available: true,
  normalizedEmail: `${email}@solace.test`,
  message: "",
}));
const mockClaimInvite = jest.fn(async (): Promise<{ ok: boolean; error?: string }> => ({ ok: true }));

jest.mock("react-native", () => {
  const Pass = ({ children, accessibilityRole }: { children?: ReactNode; accessibilityRole?: string }) => (
    <div role={accessibilityRole}>{children}</div>
  );
  return {
    AccessibilityInfo: { announceForAccessibility: (message: string) => mockAnnounce(message) },
    ActivityIndicator: () => null,
    KeyboardAvoidingView: Pass,
    Platform: { OS: "ios" },
    Pressable: ({ accessibilityLabel, onPress }: { accessibilityLabel?: string; onPress?: () => void }) => (
      <button aria-label={accessibilityLabel} onClick={onPress} />
    ),
    ScrollView: Pass,
    StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
    Text: Pass,
    TextInput: ({ testID, onChangeText }: { testID?: string; onChangeText?: (text: string) => void }) => (
      <input data-testid={testID} onInput={(event) => onChangeText?.(event.currentTarget.value)} />
    ),
    View: Pass,
  };
});
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
jest.mock("expo-router", () => ({ Link: () => null, useLocalSearchParams: () => ({}) }));
jest.mock("@expo/vector-icons", () => ({ Feather: () => null }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({
    theme: jest.requireActual<typeof import("@workspace/design-tokens")>("@workspace/design-tokens").lightTheme,
  }),
}));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({
  useAuth: () => ({ signIn: mockSignIn, signUp: mockSignUp, requiresPasskeyStepUp: false, signInNotice: null }),
}));
jest.mock("@workspace/native-core/components/ThemeToggle", () => ({ ThemeToggle: () => null }));
jest.mock("@workspace/native-core/components/AppInformationLinks", () => ({ AppInformationLinks: () => null }));
jest.mock("@workspace/native-core/components/auth/RecoverAccountSheet", () => ({ RecoverAccountSheet: () => null }));
jest.mock("@workspace/native-core/hooks/use-signup", () => ({
  useInviteTokenValidation: () => mockInvite,
  useSignupDomain: () => "solace.test",
}));
jest.mock("@workspace/native-core/lib/api", () => ({
  accountApiService: { checkEmailAvailability: (email: string) => mockCheckEmail(email) },
  inviteApiService: {},
}));
jest.mock("@workspace/native-core/lib/invite-signup", () => ({
  ...jest.requireActual<typeof import("@workspace/native-core/lib/invite-signup")>("@workspace/native-core/lib/invite-signup"),
  claimSignupInvite: () => mockClaimInvite(),
}));
jest.mock("@workspace/logger", () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), ok: jest.fn() }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let container: HTMLDivElement;
const press = (label: string) =>
  act(async () => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.click());
const type = (testID: string, value: string) =>
  act(async () => {
    const input = container.querySelector<HTMLInputElement>(`[data-testid="${testID}"]`);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });
const alerts = () => Array.from(container.querySelectorAll("[role=alert]"), (element) => element.textContent);

beforeEach(() => {
  mockAnnounce.mockClear();
  mockInvite = { status: "idle" };
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => act(() => root.unmount()));

it("reads out what is wrong with the sign-in form each time it is sent", async () => {
  await act(async () => root.render(<SignInScreen />));
  await press("Sign in");
  await press("Sign in");

  expect(alerts()).toEqual(["Email is required", "Password is required"]);
  expect(mockAnnounce.mock.calls).toEqual([
    ["Email is required. Password is required"],
    ["Email is required. Password is required"],
  ]);
});

it("reads out why the server refused a sign-in", async () => {
  await act(async () => root.render(<SignInScreen />));
  await type("sign-in-email", "avery@solace.test");
  await type("sign-in-password", "example-pw");
  await press("Sign in");

  expect(alerts()).toEqual(["That password is not right."]);
  expect(mockAnnounce.mock.calls).toEqual([["That password is not right."]]);
});

it("reads out what is wrong with the sign-up form", async () => {
  await act(async () => root.render(<SignUpScreen />));
  await press("Create account");

  expect(alerts()).toEqual(["Name is required", "Solace email is required", "Password is required"]);
  expect(mockAnnounce).toHaveBeenCalledWith(expect.stringMatching(/^Name is required\. Solace email is required\. .+\. Password is required$/));
});

it("refuses a password longer than the server takes, before the invite is claimed", async () => {
  await act(async () => root.render(<SignUpScreen />));
  await type("sign-up-name", "Avery Example");
  await type("sign-up-email", "avery");
  await type("sign-up-invite", "invite-token");
  await type("sign-up-password", "x".repeat(129));
  await press("Create account");

  expect(alerts()).toEqual(["Password must be at most 128 characters"]);
  expect(mockClaimInvite).not.toHaveBeenCalled();
});

it("reads out what became of the invite check, once, and not while it runs", async () => {
  mockInvite = { status: "checking" };
  await act(async () => root.render(<SignUpScreen />));
  expect(mockAnnounce).not.toHaveBeenCalled();
  mockInvite = { status: "invalid", reason: "That invite has expired." };
  await act(async () => root.render(<SignUpScreen />));
  await act(async () => root.render(<SignUpScreen />));
  expect(mockAnnounce.mock.calls).toEqual([[expect.stringContaining("That invite has expired.")]]);
});

it.each([
  ["the address is taken", () => mockCheckEmail.mockResolvedValueOnce({ available: false, normalizedEmail: "", message: "That address is taken." }), "That address is taken."],
  ["the invite is refused", () => mockClaimInvite.mockResolvedValueOnce({ ok: false, error: "That invite was already used." }), "That invite was already used."],
  ["the account cannot be made", () => mockSignUp.mockRejectedValueOnce(new Error("Try again later.")), "Try again later."],
])("reads out that %s", async (_case, refuse, message) => {
  refuse();
  await act(async () => root.render(<SignUpScreen />));
  await type("sign-up-name", "Avery Example");
  await type("sign-up-email", "avery");
  await type("sign-up-invite", "invite-token");
  await type("sign-up-password", "example-pw");
  await press("Create account");

  expect(mockAnnounce.mock.calls).toEqual([[message]]);
  expect(container.textContent).toContain(message);
});
