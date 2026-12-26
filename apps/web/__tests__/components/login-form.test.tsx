/** @jest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import React, { act } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";

const mockRouterReplace = jest.fn();
const mockStartRouteTransition = jest.fn();
const mockCompleteAuthNavigation = jest.fn();
const mockRefetchSession = jest.fn(async (_options?: unknown) => undefined);
let mockSearchParams = new URLSearchParams();
let mockAuthNavigationPending = false;

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({
    children,
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

jest.mock("next/navigation", () => ({
  useSearchParams: () => mockSearchParams,
}));

jest.mock("next-themes", () => ({
  useTheme: () => ({
    theme: undefined,
  }),
}));

jest.mock("@workspace/logger", () => ({
  createLogger: () => ({
    error: jest.fn(),
    warn: jest.fn(),
  }),
}));

jest.mock("@workspace/ui/hooks", () => ({
  usePrefersReducedMotion: () => true,
}));

jest.mock("lucide-react", () => {
  const Icon = () => null;

  return {
    Github: Icon,
    Key: Icon,
    Eye: Icon,
    EyeOff: Icon,
    ArrowRight: Icon,
    Check: Icon,
    X: Icon,
    XIcon: Icon,
    Ticket: Icon,
  };
});

jest.mock("@workspace/ui/components/layout", () => ({
  LogoMark: ({ label }: { label?: string }) => <span role="img" aria-label={label} />,
  ThemeToggle: () => <button type="button">Theme</button>,
}));

jest.mock("@workspace/ui/components/ui", () => ({
  PageLoadingOverlay: () => <div data-testid="loading-overlay">Loading</div>,
}));

jest.mock("@workspace/ui/components/ui/button", () => ({
  Button: ({
    children,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
}));

jest.mock("@workspace/ui/components/ui/input", () => ({
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <input {...props} />
  ),
}));

jest.mock("@workspace/ui/components/ui/label", () => ({
  Label: ({
    children,
    ...props
  }: React.LabelHTMLAttributes<HTMLLabelElement>) => (
    <label {...props}>{children}</label>
  ),
}));

jest.mock("@/hooks/use-smooth-router", () => ({
  useSmoothRouter: () => ({
    replace: mockRouterReplace,
    startRouteTransition: mockStartRouteTransition,
  }),
}));

jest.mock("@/lib/api-url", () => ({
  getAppBaseUrl: () => "https://solace.test",
  resolveAuthRedirectTarget: () => ({
    external: false,
    href: "/calendar",
  }),
}));

jest.mock("@/lib/auth-navigation", () => ({
  completeAuthNavigation: (
    ...args: Parameters<typeof mockCompleteAuthNavigation>
  ) => mockCompleteAuthNavigation(...args),
  isAuthNavigationPending: () => mockAuthNavigationPending,
}));

jest.mock("@/lib/api-clients", () => ({
  accountApiService: {
    getSignupConfig: jest.fn(),
    checkEmailAvailability: jest.fn(),
    getAuthStatus: jest.fn(),
  },
  inviteApiService: {
    validateInviteToken: jest.fn(),
    claimInviteToken: jest.fn(),
  },
}));

const mockPendingPassword: { current: string | null } = { current: null };
jest.mock("@/lib/e2ee-password-cache", () => ({
  clearAuthPasswords: jest.fn(),
  clearPendingAuthPassword: jest.fn(() => {
    mockPendingPassword.current = null;
  }),
  peekPendingAuthPassword: () => mockPendingPassword.current,
  storePendingAuthPassword: jest.fn((password: string) => {
    mockPendingPassword.current = password;
  }),
}));

jest.mock("@/lib/e2ee-bootstrap", () => ({
  unlockWithSignInPassword: jest.fn(),
}));

jest.mock("@/lib/auth-local-state", () => ({
  clearOrphanedClientAuthArtifacts: jest.fn(),
  endLockedSession: jest.fn(),
  reconcileAuthSession: jest.fn(),
  settleLocalWipe: jest.fn(),
}));

jest.mock("@/lib/auth-client", () => ({
  authClient: {
    getSession: jest.fn(),
    signIn: {
      passkey: jest.fn(),
    },
  },
  signIn: {
    email: jest.fn(),
  },
  signUp: {
    email: jest.fn(),
  },
  useSession: jest.fn(),
}));

import { LoginForm } from "@/app/(app)/login/login-form-entry";
import { accountApiService, inviteApiService } from "@/lib/api-clients";
import { authClient, signIn, signUp, useSession } from "@/lib/auth-client";
import { leaveDepartureNotice, takeDepartureNotice } from "@/lib/departure-notice";
import { isNewAccount, setNewAccount } from "@/lib/new-account";
import { authSessionDataFixture } from "@/__tests__/mocks/auth-session";
import {
  clearAuthPasswords,
  clearPendingAuthPassword,
  storePendingAuthPassword,
} from "@/lib/e2ee-password-cache";
import { unlockWithSignInPassword } from "@/lib/e2ee-bootstrap";
import {
  clearOrphanedClientAuthArtifacts,
  endLockedSession,
  reconcileAuthSession,
  settleLocalWipe,
} from "@/lib/auth-local-state";

const mockUseSession = jest.mocked(useSession);
const mockGetSession = jest.mocked<(...args: Parameters<typeof authClient.getSession>) => Promise<unknown>>(authClient.getSession);
const mockPasskeySignIn = jest.mocked(authClient.signIn.passkey);
const mockEmailSignIn = jest.mocked<(...args: Parameters<typeof signIn.email>) => Promise<unknown>>(signIn.email);
const mockEmailSignUp = jest.mocked<(...args: Parameters<typeof signUp.email>) => Promise<unknown>>(signUp.email);
const mockCheckEmailAvailability = jest.mocked(
  accountApiService.checkEmailAvailability,
);
const mockGetSignupConfig = jest.mocked(accountApiService.getSignupConfig);
const mockGetAuthStatus = jest.mocked(accountApiService.getAuthStatus);
const mockValidateInviteToken = jest.mocked(
  inviteApiService.validateInviteToken,
);
const mockClaimInviteToken = jest.mocked(inviteApiService.claimInviteToken);
const mockStorePendingAuthPassword = jest.mocked(storePendingAuthPassword);
const mockClearAuthPasswords = jest.mocked(clearAuthPasswords);
const mockClearPendingAuthPassword = jest.mocked(clearPendingAuthPassword);
const mockUnlockWithSignInPassword = jest.mocked(unlockWithSignInPassword);
const mockEndLockedSession = jest.mocked(endLockedSession);
const mockClearOrphanedClientAuthArtifacts = jest.mocked(
  clearOrphanedClientAuthArtifacts,
);
const mockReconcileAuthSession = jest.mocked(reconcileAuthSession);
const mockSettleLocalWipe = jest.mocked(settleLocalWipe);

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  );

  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("LoginForm", () => {
  beforeEach(() => {
    setNewAccount(null);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockSearchParams = new URLSearchParams();
    mockUseSession.mockReturnValue({
      data: null,
      isPending: false,
      isRefetching: false,
      error: null,
      refetch: mockRefetchSession,
    });
    mockGetSignupConfig.mockResolvedValue({
      defaultEmailDomain: "solace.onl",
    });
    mockValidateInviteToken.mockResolvedValue({
      valid: true,
      inviteId: "invite-1",
      email: "avery@example.com",
      inviterName: "Avery",
    });
    mockClaimInviteToken.mockResolvedValue({
      success: true,
      inviteId: "invite-1",
    });
    mockCheckEmailAvailability.mockResolvedValue({
      email: "avery",
      localPart: "avery",
      domain: "solace.onl",
      normalizedEmail: "avery@solace.onl",
      available: true,
      code: "available",
      message: "That email address is available.",
    });
    mockEmailSignIn.mockResolvedValue({});
    mockGetSession.mockResolvedValue({ data: null, error: null });
    mockPendingPassword.current = null;
    mockUnlockWithSignInPassword.mockResolvedValue(null);
    mockEmailSignUp.mockResolvedValue({ data: { user: { id: "user-new" } }, error: null });
    mockPasskeySignIn.mockResolvedValue({
      data: authSessionDataFixture,
      error: null,
    });
    mockGetAuthStatus.mockResolvedValue({
      authenticated: true,
      hasPasskeys: false,
      requiresPasskeyStepUp: false,
    });
    mockReconcileAuthSession.mockResolvedValue({ status: "authenticated" });
    mockSettleLocalWipe.mockResolvedValue(undefined);
    (
      globalThis as typeof globalThis & {
        PublicKeyCredential?: typeof PublicKeyCredential;
      }
    ).PublicKeyCredential = function PublicKeyCredential() {} as any;
    (
      window as typeof window & {
        PublicKeyCredential?: typeof PublicKeyCredential;
      }
    ).PublicKeyCredential = function PublicKeyCredential() {} as any;
    mockCompleteAuthNavigation.mockReset();
    mockAuthNavigationPending = false;
    mockCompleteAuthNavigation.mockImplementation(() => { mockAuthNavigationPending = true; });
    mockRefetchSession.mockReset();
    mockRefetchSession.mockResolvedValue(undefined as never);
    mockClearOrphanedClientAuthArtifacts.mockClear();
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    jest.clearAllMocks();
    jest.useRealTimers();
  });

  async function renderForm() {
    await act(async () => {
      root.render(<QueryClientProvider client={new QueryClient()}><LoginForm /></QueryClientProvider>);
      await Promise.resolve();
    });
  }

  it("offers the ruins wallpaper only on desktop, with no network fallback on phones", async () => {
    await renderForm();
    const source = container.querySelector("picture source");
    expect(source?.getAttribute("media")).toBe("(width >= 64rem)");
    expect(source?.getAttribute("srcset")).toContain("/wallpapers/ruins-2538.webp 2538w");
    expect(container.querySelector("picture img")?.getAttribute("src")).toMatch(/^data:/);
  });

  it("shows once why the page before it ended the session", async () => {
    leaveDepartureNotice("Your session ended before Solace could confirm the deletion. Sign in to check.");
    await renderForm();
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "Your session ended before Solace could confirm the deletion. Sign in to check.",
    );
    expect(takeDepartureNotice()).toBeNull();
  });

  it("shows the clarified sign-up subtitle when switching to sign-up mode", async () => {
    await renderForm();

    const signUpButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent === "Sign up",
    );

    await act(async () => {
      signUpButton?.click();
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Create an account");
    expect(container.textContent).toContain(
      "Choose your @solace.onl Solace email and password.",
    );
    expect(container.textContent).toContain("Full name");
    expect(container.textContent).toContain("Solace email");
    expect(mockGetSignupConfig).toHaveBeenCalled();
  });

  it("renders the configured signup domain in sign-up mode", async () => {
    mockGetSignupConfig.mockResolvedValueOnce({
      defaultEmailDomain: "team.solace.onl",
    });

    await renderForm();

    const signUpButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent === "Sign up",
    );

    await act(async () => {
      signUpButton?.click();
      await Promise.resolve();
    });

    expect(container.textContent).toContain(
      "Choose your @team.solace.onl Solace email and password.",
    );
    expect(container.textContent).toContain("@team.solace.onl");
  });

  it("opens the recovery-kit reset for a forgotten password, with support for accounts without a kit", async () => {
    // Radix's Switch measures itself; jsdom has no ResizeObserver.
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    await renderForm();

    const forgotPasswordButton = Array.from(
      container.querySelectorAll("button"),
    ).find((element) => element.textContent === "Forgot password?");

    await act(async () => {
      forgotPasswordButton?.click();
      await Promise.resolve();
    });

    expect(document.body.textContent).toContain("Reset your password");
    expect(document.body.textContent).toContain(
      "No recovery kit? Email support@solace.onl from a different email address and include your Solace address.",
    );
    expect(container.textContent).toContain("Welcome back");
    expect(container.querySelector("#password")).not.toBeNull();
  });

  it("stores the pending auth password after a successful email sign-in", async () => {
    await renderForm();

    const emailInput = container.querySelector(
      "#email",
    ) as HTMLInputElement | null;
    const passwordInput = container.querySelector(
      "#password",
    ) as HTMLInputElement | null;
    const submitButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Sign in"),
    );

    await act(async () => {
      setInputValue(emailInput as HTMLInputElement, "avery@solace.onl");
      setInputValue(passwordInput as HTMLInputElement, "secret-password");
      submitButton?.click();
      await Promise.resolve();
    });

    expect(mockEmailSignIn).toHaveBeenCalledWith({
      email: "avery@solace.onl",
      password: "secret-password",
    });
    expect(mockStorePendingAuthPassword).toHaveBeenCalledWith(
      "secret-password",
      "avery@solace.onl",
    );
    expect(
      mockStorePendingAuthPassword.mock.invocationCallOrder[0],
    ).toBeLessThan(mockEmailSignIn.mock.invocationCallOrder[0] ?? Infinity);
    expect(document.cookie).not.toContain("solace_enc_pw");
  });

  it("opens the encryption keys with the sign-in password before leaving the page", async () => {
    mockGetSession.mockResolvedValue({ data: authSessionDataFixture, error: null });
    await renderForm();

    const emailInput = container.querySelector("#email") as HTMLInputElement | null;
    const passwordInput = container.querySelector("#password") as HTMLInputElement | null;
    const submitButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Sign in"),
    );

    await act(async () => {
      setInputValue(emailInput as HTMLInputElement, "avery@solace.onl");
      setInputValue(passwordInput as HTMLInputElement, "secret-password");
      submitButton?.click();
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mockUnlockWithSignInPassword).toHaveBeenCalledWith(
      authSessionDataFixture.user.id,
    );
    expect(mockCompleteAuthNavigation).toHaveBeenCalledTimes(1);
    expect(
      mockUnlockWithSignInPassword.mock.invocationCallOrder[0],
    ).toBeLessThan(mockCompleteAuthNavigation.mock.invocationCallOrder[0] ?? 0);
    expect(mockPendingPassword.current).toBeNull();
  });

  it("ends the session with the notice instead of continuing when the sign-in password cannot open the keys", async () => {
    mockGetSession.mockResolvedValue({ data: authSessionDataFixture, error: null });
    mockUnlockWithSignInPassword.mockResolvedValue("cannot-open");
    await renderForm();

    const emailInput = container.querySelector("#email") as HTMLInputElement | null;
    const passwordInput = container.querySelector("#password") as HTMLInputElement | null;
    const submitButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Sign in"),
    );

    await act(async () => {
      setInputValue(emailInput as HTMLInputElement, "avery@solace.onl");
      setInputValue(passwordInput as HTMLInputElement, "secret-password");
      submitButton?.click();
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mockEndLockedSession).toHaveBeenCalledWith("cannot-open");
    expect(mockCompleteAuthNavigation).not.toHaveBeenCalled();
    expect(mockPendingPassword.current).toBeNull();
  });

  it("checks email availability before signing up with email", async () => {
    await renderForm();

    const signUpButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent === "Sign up",
    );

    await act(async () => {
      signUpButton?.click();
      await Promise.resolve();
    });

    const nameInput = container.querySelector(
      "#name",
    ) as HTMLInputElement | null;
    const desiredEmailInput = container.querySelector(
      "#desired-email",
    ) as HTMLInputElement | null;
    const inviteTokenInput = container.querySelector(
      "#invite-token",
    ) as HTMLInputElement | null;
    const passwordInput = container.querySelector(
      "#password",
    ) as HTMLInputElement | null;
    const submitButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Create account"),
    );

    await act(async () => {
      setInputValue(nameInput as HTMLInputElement, "Avery");
      setInputValue(desiredEmailInput as HTMLInputElement, "Avery");
      setInputValue(inviteTokenInput as HTMLInputElement, "valid-invite-token");
      setInputValue(passwordInput as HTMLInputElement, "Secret123!");
      submitButton?.click();
      await Promise.resolve();
    });

    expect(mockCheckEmailAvailability).toHaveBeenCalledWith("avery");
    expect(mockClaimInviteToken).toHaveBeenCalledWith(
      "valid-invite-token",
      "avery@solace.onl",
    );
    expect(mockEmailSignUp).toHaveBeenCalledWith({
      email: "avery@solace.onl",
      password: "Secret123!",
      name: "Avery",
    });
    expect(mockStorePendingAuthPassword).toHaveBeenCalledWith(
      "Secret123!",
      expect.any(String),
    );
    expect(document.cookie).not.toContain("solace_enc_pw");
    expect(isNewAccount("user-new")).toBe(true);
  });

  it("clears the sign-in secret and releases the form when signup rejects", async () => {
    mockEmailSignUp.mockRejectedValueOnce(new Error("Synthetic signup failure"));
    await renderForm();
    await act(async () => {
      Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Sign up")?.click();
    });
    await act(async () => {
      for (const [selector, value] of [["#name", "Avery"], ["#desired-email", "avery"], ["#invite-token", "valid-invite-token"], ["#password", "Secret123!"]] as const) {
        const input = container.querySelector<HTMLInputElement>(selector);
        if (!input) throw new Error("Missing signup input");
        setInputValue(input, value);
      }
      Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.includes("Create account"))?.click();
    });
    expect(mockEmailSignUp).toHaveBeenCalled();
    expect(mockPendingPassword.current).toBeNull();
    expect(isNewAccount("user-new")).toBe(false);
    expect(container.textContent).not.toContain("Creating account…");
  });

  it("refuses a password the server would, before the invite is claimed", async () => {
    await renderForm();
    await act(async () => {
      Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Sign up")?.click();
    });
    const submit = async (password: string) => {
      await act(async () => {
        for (const [selector, value] of [["#name", "Avery"], ["#desired-email", "avery"], ["#invite-token", "valid-invite-token"], ["#password", password]] as const) {
          const input = container.querySelector<HTMLInputElement>(selector);
          if (!input) throw new Error("Missing signup input");
          setInputValue(input, value);
        }
        Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.includes("Create account"))?.click();
      });
    };
    await submit(`Aa1!${"x".repeat(125)}`);
    expect(container.textContent).toContain("At most 128 characters");
    expect(mockClaimInviteToken).not.toHaveBeenCalled();

    await submit(`Aa1!${"x".repeat(124)}`);
    expect(mockClaimInviteToken).toHaveBeenCalledTimes(1);
  });

  it("shows the availability error and skips sign-up when the Solace email is taken", async () => {
    mockCheckEmailAvailability.mockResolvedValueOnce({
      email: "avery",
      localPart: "avery",
      domain: "solace.onl",
      normalizedEmail: "avery@solace.onl",
      available: false,
      code: "already_in_use",
      message: "That Solace email is already in use.",
    });

    await renderForm();

    const signUpButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent === "Sign up",
    );

    await act(async () => {
      signUpButton?.click();
      await Promise.resolve();
    });

    const nameInput = container.querySelector(
      "#name",
    ) as HTMLInputElement | null;
    const desiredEmailInput = container.querySelector(
      "#desired-email",
    ) as HTMLInputElement | null;
    const passwordInput = container.querySelector(
      "#password",
    ) as HTMLInputElement | null;
    const submitButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Create account"),
    );

    await act(async () => {
      setInputValue(nameInput as HTMLInputElement, "Avery");
      setInputValue(desiredEmailInput as HTMLInputElement, "Avery");
      setInputValue(passwordInput as HTMLInputElement, "Secret123!");
      submitButton?.click();
      await Promise.resolve();
    });

    expect(container.textContent).toContain(
      "That Solace email is already in use.",
    );
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(document.activeElement).toBe(desiredEmailInput);
    expect(desiredEmailInput?.getAttribute("aria-invalid")).toBe("true");
    expect(desiredEmailInput?.getAttribute("aria-describedby")).toContain(
      "login-error",
    );
    expect(mockEmailSignUp).not.toHaveBeenCalled();
    expect(mockStorePendingAuthPassword).not.toHaveBeenCalled();
    expect(mockUnlockWithSignInPassword).not.toHaveBeenCalled();
  });

  it("shows the invite claim error without attempting sign-up when the chosen email is already claimed elsewhere", async () => {
    mockClaimInviteToken.mockResolvedValueOnce({
      success: false,
      reason: "That email address already has an account.",
    });

    await renderForm();

    const signUpButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent === "Sign up",
    );

    await act(async () => {
      signUpButton?.click();
      await Promise.resolve();
    });

    const nameInput = container.querySelector(
      "#name",
    ) as HTMLInputElement | null;
    const desiredEmailInput = container.querySelector(
      "#desired-email",
    ) as HTMLInputElement | null;
    const inviteTokenInput = container.querySelector(
      "#invite-token",
    ) as HTMLInputElement | null;
    const passwordInput = container.querySelector(
      "#password",
    ) as HTMLInputElement | null;
    const submitButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Create account"),
    );

    await act(async () => {
      setInputValue(nameInput as HTMLInputElement, "Avery");
      setInputValue(desiredEmailInput as HTMLInputElement, "Avery");
      setInputValue(inviteTokenInput as HTMLInputElement, "invite-token");
      setInputValue(passwordInput as HTMLInputElement, "Secret123!");
      submitButton?.click();
      await Promise.resolve();
    });

    expect(container.textContent).toContain(
      "That email address already has an account.",
    );
    expect(mockEmailSignUp).not.toHaveBeenCalled();
  });

  it("keeps existing auth state recoverable when email auth throws", async () => {
    mockEmailSignIn.mockRejectedValueOnce(
      new Error("Authentication failed hard."),
    );

    await renderForm();

    const emailInput = container.querySelector(
      "#email",
    ) as HTMLInputElement | null;
    const passwordInput = container.querySelector(
      "#password",
    ) as HTMLInputElement | null;
    const submitButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Sign in"),
    );

    await act(async () => {
      setInputValue(emailInput as HTMLInputElement, "avery@solace.onl");
      setInputValue(passwordInput as HTMLInputElement, "secret-password");
      submitButton?.click();
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Authentication failed hard.");
    expect(mockStorePendingAuthPassword).toHaveBeenCalledWith(
      "secret-password",
      expect.any(String),
    );
    expect(mockClearPendingAuthPassword).toHaveBeenCalled();
    expect(mockUnlockWithSignInPassword).not.toHaveBeenCalled();
    expect(mockClearAuthPasswords).not.toHaveBeenCalled();
  });

  it("finishes login when a lost sign-in response still created the requested session", async () => {
    mockEmailSignIn.mockRejectedValueOnce(new Error("response lost"));
    mockGetSession.mockResolvedValueOnce({
      data: {
        user: {
          id: "user-1",
          email: "avery@solace.onl",
        },
      },
      error: null,
    });

    await renderForm();

    const emailInput = container.querySelector(
      "#email",
    ) as HTMLInputElement | null;
    const passwordInput = container.querySelector(
      "#password",
    ) as HTMLInputElement | null;
    const submitButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Sign in"),
    );

    await act(async () => {
      setInputValue(emailInput as HTMLInputElement, "avery@solace.onl");
      setInputValue(passwordInput as HTMLInputElement, "Secret123!");
      submitButton?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockGetSession).toHaveBeenCalledWith({
      query: { disableCookieCache: true },
    });
    expect(mockStorePendingAuthPassword).toHaveBeenCalledWith(
      "Secret123!",
      expect.any(String),
    );
    expect(mockCompleteAuthNavigation).toHaveBeenCalled();
  });

  it("shows a passkey completion notice when step-up is required on a device without passkey support", async () => {
    mockGetAuthStatus.mockResolvedValueOnce({
      authenticated: true,
      hasPasskeys: true,
      requiresPasskeyStepUp: true,
    });
    Reflect.set(globalThis, "PublicKeyCredential", undefined);
    Reflect.set(window, "PublicKeyCredential", undefined);

    await renderForm();

    const emailInput = container.querySelector(
      "#email",
    ) as HTMLInputElement | null;
    const passwordInput = container.querySelector(
      "#password",
    ) as HTMLInputElement | null;
    const submitButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Sign in"),
    );

    await act(async () => {
      setInputValue(emailInput as HTMLInputElement, "avery@solace.onl");
      setInputValue(passwordInput as HTMLInputElement, "secret-password");
      submitButton?.click();
      await Promise.resolve();
    });

    expect(mockPasskeySignIn).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      "Password accepted. Check your device to finish signing in with your passkey.",
    );
  });

  it("auto-prompts passkey step-up after password sign-in without clearing cached auth passwords", async () => {
    mockGetAuthStatus
      .mockResolvedValueOnce({
        authenticated: true,
        hasPasskeys: true,
        requiresPasskeyStepUp: true,
      })
      .mockResolvedValue({
        authenticated: true,
        hasPasskeys: true,
        requiresPasskeyStepUp: false,
      });

    await renderForm();

    const emailInput = container.querySelector(
      "#email",
    ) as HTMLInputElement | null;
    const passwordInput = container.querySelector(
      "#password",
    ) as HTMLInputElement | null;
    const submitButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Sign in"),
    );

    await act(async () => {
      setInputValue(emailInput as HTMLInputElement, "avery@solace.onl");
      setInputValue(passwordInput as HTMLInputElement, "secret-password");
      submitButton?.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockClearAuthPasswords).not.toHaveBeenCalled();
    expect(mockPasskeySignIn).toHaveBeenCalledWith();
  });

  it("redirects after a successful auto-prompted passkey step-up", async () => {
    mockGetAuthStatus
      .mockResolvedValueOnce({
        authenticated: true,
        hasPasskeys: true,
        requiresPasskeyStepUp: true,
      })
      .mockResolvedValue({
        authenticated: true,
        hasPasskeys: true,
        requiresPasskeyStepUp: false,
      });
    mockPasskeySignIn.mockResolvedValue({
      data: authSessionDataFixture,
      error: null,
    });

    await renderForm();

    const emailInput = container.querySelector(
      "#email",
    ) as HTMLInputElement | null;
    const passwordInput = container.querySelector(
      "#password",
    ) as HTMLInputElement | null;
    const submitButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Sign in"),
    );

    await act(async () => {
      setInputValue(emailInput as HTMLInputElement, "avery@solace.onl");
      setInputValue(passwordInput as HTMLInputElement, "secret-password");
      submitButton?.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockPasskeySignIn).toHaveBeenCalledWith();
    expect(mockCompleteAuthNavigation).toHaveBeenCalledWith("/calendar");
  });

  it("debounces both sign-up fields and cancels the link token on edit", async () => {
    jest.useFakeTimers();
    mockSearchParams = new URLSearchParams("invite=original");
    await renderForm();
    const email = container.querySelector<HTMLInputElement>("#desired-email");
    const invite = container.querySelector<HTMLInputElement>("#invite-token");
    if (!email || !invite) throw new Error("Missing sign-up fields");
    act(() => {
      setInputValue(email, "First");
      setInputValue(email, "Second");
      setInputValue(invite, "replacement");
    });
    await act(async () => jest.advanceTimersByTimeAsync(499));
    expect(mockCheckEmailAvailability).not.toHaveBeenCalled();
    expect(mockValidateInviteToken).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTimeAsync(10));
    expect(mockCheckEmailAvailability).toHaveBeenCalledTimes(1);
    expect(mockCheckEmailAvailability).toHaveBeenCalledWith("second");
    expect(mockValidateInviteToken).toHaveBeenCalledTimes(1);
    expect(mockValidateInviteToken).toHaveBeenCalledWith("replacement");
    expect(container.textContent).toContain("Valid — invited by Avery");
  });

  it("ignores an earlier invite validation after the user replaces the token", async () => {
    jest.useFakeTimers();
    mockSearchParams = new URLSearchParams("invite=original");
    let finish = () => {};
    mockValidateInviteToken.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ valid: false, reason: "Old response" });
    }));
    await renderForm();
    await act(async () => jest.advanceTimersByTimeAsync(510));
    expect(mockValidateInviteToken).toHaveBeenCalledWith("original");
    const invite = container.querySelector<HTMLInputElement>("#invite-token");
    if (!invite) throw new Error("Missing invite field");
    act(() => setInputValue(invite, "replacement"));
    await act(async () => jest.advanceTimersByTimeAsync(510));
    await act(async () => {
      finish();
      await jest.advanceTimersByTimeAsync(10);
    });
    expect(container.textContent).toContain("Valid — invited by Avery");
    expect(container.textContent).not.toContain("Old response");
  });

  it("pre-fills the invite token from the ?invite= URL param and switches to sign-up mode", async () => {
    mockSearchParams = new URLSearchParams("invite=url-pre-fill-token");

    await renderForm();

    const inviteTokenInput = container.querySelector(
      "#invite-token",
    ) as HTMLInputElement | null;

    expect(inviteTokenInput?.value).toBe("url-pre-fill-token");
    expect(container.textContent).toContain("Create an account");
  });

  it("recovers stale client sessions instead of redirecting from the login page", async () => {
    mockUseSession.mockReturnValue({
      data: authSessionDataFixture,
      isPending: false,
      isRefetching: false,
      error: null,
      refetch: mockRefetchSession,
    });
    mockReconcileAuthSession.mockResolvedValue({ status: "recovered" });

    await renderForm();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockReconcileAuthSession).toHaveBeenCalledWith({
      hasClientSession: true,
      reason: "login-page-reconcile",
    });
    expect(mockRefetchSession).toHaveBeenCalledWith({
      query: { disableCookieCache: true },
    });
    expect(mockCompleteAuthNavigation).not.toHaveBeenCalled();
  });

  it("lets password sign-in finish once when Better Auth publishes the session early", async () => {
    let finishStatus = () => {};
    mockGetAuthStatus.mockReturnValue(new Promise((resolve) => {
      finishStatus = () => resolve({ authenticated: true, hasPasskeys: false, requiresPasskeyStepUp: false });
    }));
    await renderForm();
    const emailInput = container.querySelector<HTMLInputElement>("#email");
    const passwordInput = container.querySelector<HTMLInputElement>("#password");
    const form = container.querySelector("form");
    if (!emailInput || !passwordInput || !form) throw new Error("Missing login form");
    act(() => {
      setInputValue(emailInput, "fixture@solace.onl");
      setInputValue(passwordInput, "FixturePassword1!");
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(mockGetAuthStatus).toHaveBeenCalledTimes(1);
    mockUseSession.mockReturnValue({ data: authSessionDataFixture, isPending: false, isRefetching: false, error: null, refetch: mockRefetchSession });
    await renderForm();
    expect(mockReconcileAuthSession).not.toHaveBeenCalledWith(
      expect.objectContaining({ hasClientSession: true }),
    );
    expect(mockGetAuthStatus).toHaveBeenCalledTimes(1);
    await act(async () => finishStatus());
    await renderForm();
    expect(mockCompleteAuthNavigation).toHaveBeenCalledTimes(1);
    expect(mockGetAuthStatus).toHaveBeenCalledTimes(1);
  });

  it("stays on login and prompts for passkey when step-up is required", async () => {
    mockUseSession.mockReturnValue({
      data: authSessionDataFixture,
      isPending: false,
      isRefetching: false,
      error: null,
      refetch: mockRefetchSession,
    });
    mockGetAuthStatus.mockResolvedValue({
      authenticated: true,
      hasPasskeys: true,
      requiresPasskeyStepUp: true,
    });
    mockPasskeySignIn.mockImplementation(
      () => new Promise(() => undefined) as never,
    );

    await renderForm();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockCompleteAuthNavigation).not.toHaveBeenCalled();
    expect(mockPasskeySignIn).toHaveBeenCalledWith();
    expect(container.textContent).toContain("Verify your passkey");
    expect(container.textContent).toContain(
      "This device still needs to verify a passkey registered on another device.",
    );
  });

  it("clears orphaned local auth artifacts before email sign-in", async () => {
    await renderForm();

    const emailInput = container.querySelector(
      "#email",
    ) as HTMLInputElement | null;
    const passwordInput = container.querySelector(
      "#password",
    ) as HTMLInputElement | null;
    const submitButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Sign in"),
    );

    await act(async () => {
      setInputValue(emailInput as HTMLInputElement, "avery@solace.onl");
      setInputValue(passwordInput as HTMLInputElement, "secret-password");
      submitButton?.click();
      await Promise.resolve();
    });

    expect(mockClearOrphanedClientAuthArtifacts).toHaveBeenCalled();
  });

  it("holds the password and signs in only after a running wipe has ended, and starts no session check meanwhile", async () => {
    let finishWipe = () => {};
    mockSettleLocalWipe.mockReturnValue(
      new Promise((resolve) => {
        finishWipe = () => resolve();
      }),
    );
    await renderForm();
    expect(mockReconcileAuthSession).toHaveBeenCalledTimes(1);
    expect(mockReconcileAuthSession).toHaveBeenCalledWith({
      hasClientSession: false,
      reason: "login-page-reconcile",
    });

    const emailInput = container.querySelector<HTMLInputElement>("#email");
    const passwordInput = container.querySelector<HTMLInputElement>("#password");
    const form = container.querySelector("form");
    if (!emailInput || !passwordInput || !form) throw new Error("Missing login form");
    act(() => {
      setInputValue(emailInput, "fixture@solace.test");
      setInputValue(passwordInput, "FixturePassword1!");
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    // A focus refetch flips the client session to pending and back while the sign-in runs.
    mockUseSession.mockReturnValue({ data: null, isPending: true, isRefetching: true, error: null, refetch: mockRefetchSession });
    await renderForm();
    mockUseSession.mockReturnValue({ data: null, isPending: false, isRefetching: false, error: null, refetch: mockRefetchSession });
    await renderForm();

    expect(mockReconcileAuthSession).toHaveBeenCalledTimes(1);
    expect(mockStorePendingAuthPassword).not.toHaveBeenCalled();
    expect(mockEmailSignIn).not.toHaveBeenCalled();

    await act(async () => finishWipe());
    expect(mockStorePendingAuthPassword).toHaveBeenCalled();
    expect(mockEmailSignIn).toHaveBeenCalledTimes(1);
  });

  it("waits briefly for auth status to settle after password sign-in", async () => {
    jest.useFakeTimers();
    mockGetAuthStatus
      .mockResolvedValueOnce({
        authenticated: false,
        hasPasskeys: false,
        requiresPasskeyStepUp: false,
      })
      .mockResolvedValueOnce({
        authenticated: true,
        hasPasskeys: false,
        requiresPasskeyStepUp: false,
      });

    await renderForm();

    const emailInput = container.querySelector(
      "#email",
    ) as HTMLInputElement | null;
    const passwordInput = container.querySelector(
      "#password",
    ) as HTMLInputElement | null;
    const submitButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Sign in"),
    );

    await act(async () => {
      setInputValue(emailInput as HTMLInputElement, "avery@solace.onl");
      setInputValue(passwordInput as HTMLInputElement, "Secret123!");
      submitButton?.click();
      await Promise.resolve();
    });

    await act(async () => {
      await jest.advanceTimersByTimeAsync(150);
      await Promise.resolve();
    });

    expect(mockStorePendingAuthPassword).toHaveBeenCalledWith(
      "Secret123!",
      expect.any(String),
    );
    expect(document.cookie).not.toContain("solace_enc_pw");
    expect(mockCompleteAuthNavigation).toHaveBeenCalled();
  });

  it("continues a successful login when auth status remains unsettled", async () => {
    jest.useFakeTimers();
    mockGetAuthStatus.mockResolvedValue({
      authenticated: false,
      hasPasskeys: false,
      requiresPasskeyStepUp: false,
    });

    await renderForm();

    const emailInput = container.querySelector(
      "#email",
    ) as HTMLInputElement | null;
    const passwordInput = container.querySelector(
      "#password",
    ) as HTMLInputElement | null;
    const submitButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Sign in"),
    );

    await act(async () => {
      setInputValue(emailInput as HTMLInputElement, "avery@solace.onl");
      setInputValue(passwordInput as HTMLInputElement, "Secret123!");
      submitButton?.click();
      await Promise.resolve();
    });

    await act(async () => {
      await jest.advanceTimersByTimeAsync(550);
      await Promise.resolve();
    });

    expect(mockStorePendingAuthPassword).toHaveBeenCalledWith(
      "Secret123!",
      expect.any(String),
    );
    expect(document.cookie).not.toContain("solace_enc_pw");
    expect(container.textContent).not.toContain(
      "Local browser state was reset",
    );
    expect(mockCompleteAuthNavigation).toHaveBeenCalled();
  });

  it("continues a successful login when auth status is unavailable", async () => {
    jest.useFakeTimers();
    mockGetAuthStatus.mockRejectedValue(new Error("network"));

    await renderForm();

    const emailInput = container.querySelector(
      "#email",
    ) as HTMLInputElement | null;
    const passwordInput = container.querySelector(
      "#password",
    ) as HTMLInputElement | null;
    const submitButton = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Sign in"),
    );

    await act(async () => {
      setInputValue(emailInput as HTMLInputElement, "avery@solace.onl");
      setInputValue(passwordInput as HTMLInputElement, "Secret123!");
      submitButton?.click();
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(550);
    });

    expect(mockCompleteAuthNavigation).toHaveBeenCalled();
    expect(container.textContent).not.toContain(
      "Local browser state was reset",
    );
  });
});
