/** @jest-environment jsdom */

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";

const mockSignOut = jest.fn();
const mockClearAuthPasswords = jest.fn();
const mockClearLegacyRememberedPassword = jest.fn();
const mockResetE2eeBootstrap = jest.fn();
const mockGetSession = jest.fn();
const mockCancelMailTrustReview = jest.fn();
const mockClearMailTrustAnchors = jest.fn<() => Promise<void>>();
const mockClearLocalSearchIndexDatabase = jest.fn<() => Promise<void>>();
const mockDeleteRecoverableE2eeDevices = jest.fn<() => Promise<void>>();
const mockListRecoverableE2eeDevices =
  jest.fn<() => Promise<Array<{ userId: string; deviceId: string }>>>();
const mockDeleteE2eeDevice = jest.fn<(deviceId: string) => Promise<unknown>>();

jest.mock("@/lib/auth-client", () => ({
  authClient: {
    getSession: (...args: unknown[]) => mockGetSession(...args),
  },
  signOut: (...args: unknown[]) => mockSignOut(...args),
}));

jest.mock("@/lib/e2ee-password-cache", () => ({
  clearAuthPasswords: (...args: unknown[]) => mockClearAuthPasswords(...args),
  clearLegacyRememberedPassword: (...args: unknown[]) =>
    mockClearLegacyRememberedPassword(...args),
}));

const mockFinishNavigation = jest.fn();
const mockBeginAuthNavigation = jest.fn((_href: string) => mockFinishNavigation);
jest.mock("@/lib/auth-navigation", () => ({
  beginAuthNavigation: (href: string) => mockBeginAuthNavigation(href),
  buildE2eeLockLoginHref: (reason: string) => `/login?e2ee=${reason}`,
}));

jest.mock("@/lib/e2ee-bootstrap", () => ({
  resetE2eeBootstrap: (...args: unknown[]) => mockResetE2eeBootstrap(...args),
}));

jest.mock("@/lib/e2ee-storage", () => ({
  deleteRecoverableE2eeDevices: () => mockDeleteRecoverableE2eeDevices(),
  listRecoverableE2eeDevices: () => mockListRecoverableE2eeDevices(),
}));

jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: {
    deleteE2eeDevice: (deviceId: string) => mockDeleteE2eeDevice(deviceId),
  },
}));

jest.mock("@/lib/mail/mail-trust-lifecycle", () => ({ cancelMailTrustReview: () => mockCancelMailTrustReview() }));
jest.mock("@/lib/mail/mail-trust-anchor-storage", () => ({ clearMailTrustAnchors: () => mockClearMailTrustAnchors() }));

jest.mock("@/lib/search/local-index-store", () => ({
  clearLocalSearchIndexDatabase: () => mockClearLocalSearchIndexDatabase(),
}));

const mockClearMailLinkHandoff = jest.fn();
jest.mock("@/lib/mail/mail-link-handoff", () => ({ clearMailLinkHandoff: () => mockClearMailLinkHandoff() }));

jest.mock("@workspace/logger", () => ({
  createLogger: () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

import { isNewAccount, setNewAccount } from "@/lib/new-account";
import {
  clearOrphanedClientAuthArtifacts,
  clearSolaceClientAuthArtifacts,
  endLockedSession,
  reconcileAuthSession,
  signOutAndClearLocalState,
} from "@/lib/auth-local-state";

describe("auth-local-state", () => {
  beforeEach(() => {
    mockClearMailTrustAnchors.mockResolvedValue(undefined);
    jest.clearAllMocks();
    mockSignOut.mockResolvedValue(undefined as never);
    mockClearLocalSearchIndexDatabase.mockResolvedValue(undefined);
    mockDeleteRecoverableE2eeDevices.mockResolvedValue(undefined);
    mockListRecoverableE2eeDevices.mockResolvedValue([]);
    mockDeleteE2eeDevice.mockResolvedValue({ success: true });
    mockGetSession.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    } as never);
  });

  afterEach(() => {
    jest.resetModules();
    jest.useRealTimers();
  });

  it("clears all Solace client auth artifacts", () => {
    setNewAccount("user-new");
    clearSolaceClientAuthArtifacts();

    expect(isNewAccount("user-new")).toBe(false);

    expect(mockClearAuthPasswords).toHaveBeenCalledTimes(1);
    expect(mockResetE2eeBootstrap).toHaveBeenCalledTimes(1);
    expect(mockClearMailLinkHandoff).toHaveBeenCalledTimes(1);
  });

  it("deletes recoverable device keys, the mail vault key and the search index from disk", () => {
    const deleteDatabase = jest.fn((_name: string) => ({}));
    Object.defineProperty(globalThis, "indexedDB", {
      value: { deleteDatabase },
      configurable: true,
    });

    clearSolaceClientAuthArtifacts();

    // The device-key database keeps keys no password envelope is known to hold.
    expect(deleteDatabase.mock.calls.map(([name]) => name)).toEqual([
      "solace-mail",
    ]);
    expect(mockDeleteRecoverableE2eeDevices).toHaveBeenCalledTimes(1);
    expect(mockClearLocalSearchIndexDatabase).toHaveBeenCalledTimes(1);
    Reflect.deleteProperty(globalThis, "indexedDB");
  });

  it("clears local mail settings so they cannot seed the next account", () => {
    localStorage.setItem("mail:displaySettings", '{"trustedSenders":["a@example.com"]}');
    localStorage.setItem("mail:composeSettings", "{}");
    localStorage.setItem("mail:listSettings", "{}");
    localStorage.setItem("mail:settingsSyncPending", "1");

    clearSolaceClientAuthArtifacts();

    expect(localStorage.getItem("mail:displaySettings")).toBeNull();
    expect(localStorage.getItem("mail:composeSettings")).toBeNull();
    expect(localStorage.getItem("mail:listSettings")).toBeNull();
    expect(localStorage.getItem("mail:settingsSyncPending")).toBeNull();
  });

  it("clears only orphaned encryption artifacts when unauthenticated", async () => {
    const result = await reconcileAuthSession({ hasClientSession: false });

    expect(result).toEqual({ status: "unauthenticated" });
    expect(mockClearLegacyRememberedPassword).toHaveBeenCalledTimes(1);
    expect(mockClearMailLinkHandoff).toHaveBeenCalledTimes(1);
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it("validates cached sessions against Better Auth's durable session", async () => {
    const result = await reconcileAuthSession({
      hasClientSession: true,
      reason: "session-mismatch",
    });

    expect(result).toEqual({ status: "authenticated" });
    expect(mockGetSession).toHaveBeenCalledWith({
      query: { disableCookieCache: true },
    });
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it("discards stale client artifacts without signing out", async () => {
    mockGetSession.mockResolvedValue({
      data: null,
      error: null,
    } as never);

    const result = await reconcileAuthSession({
      hasClientSession: true,
      reason: "session-mismatch",
    });

    expect(result).toEqual({ status: "recovered" });
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(mockClearAuthPasswords).toHaveBeenCalledTimes(1);
  });

  it("keeps the session when validation returns an error", async () => {
    mockGetSession.mockResolvedValue({
      data: null,
      error: { message: "network" },
    } as never);

    const result = await reconcileAuthSession({ hasClientSession: true });

    expect(result).toEqual({ status: "unavailable" });
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(mockClearAuthPasswords).not.toHaveBeenCalled();
  });

  it("keeps the session when validation cannot be reached", async () => {
    mockGetSession.mockRejectedValue(new Error("network") as never);

    const result = await reconcileAuthSession({ hasClientSession: true });

    expect(result).toEqual({ status: "unavailable" });
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(mockClearAuthPasswords).not.toHaveBeenCalled();
  });

  it("signs out and clears local state even when server sign-out fails", async () => {
    mockSignOut.mockRejectedValueOnce(new Error("offline") as never);

    await signOutAndClearLocalState();

    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockClearAuthPasswords).toHaveBeenCalledTimes(1);
  });

  it("deletes the server rows of recoverable device keys while the session still exists", async () => {
    mockListRecoverableE2eeDevices.mockResolvedValue([
      { userId: "user-1", deviceId: "web-device-1" },
    ]);
    mockSignOut.mockImplementation(async () => {
      expect(mockDeleteE2eeDevice).toHaveBeenCalledWith("web-device-1");
    });

    await signOutAndClearLocalState();

    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });

  it("signs out and clears local state even when the device keys cannot be read", async () => {
    mockListRecoverableE2eeDevices.mockRejectedValueOnce(new Error("IndexedDB unavailable"));

    await signOutAndClearLocalState();

    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockClearAuthPasswords).toHaveBeenCalledTimes(1);
  });

  it("still signs out when a device row cannot be deleted", async () => {
    mockListRecoverableE2eeDevices.mockResolvedValue([
      { userId: "user-1", deviceId: "web-device-1" },
    ]);
    mockDeleteE2eeDevice.mockRejectedValueOnce(new Error("offline"));

    await signOutAndClearLocalState();

    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockClearAuthPasswords).toHaveBeenCalledTimes(1);
  });

  it("clearOrphanedClientAuthArtifacts only clears orphaned encryption state", () => {
    clearOrphanedClientAuthArtifacts();

    expect(mockClearLegacyRememberedPassword).toHaveBeenCalledTimes(1);
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it("ends a locked session by signing out, then opening the login page with the reason", async () => {
    endLockedSession("cannot-open");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockBeginAuthNavigation).toHaveBeenCalledWith("/login?e2ee=cannot-open");
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockFinishNavigation).toHaveBeenCalledTimes(1);
    expect(mockSignOut.mock.invocationCallOrder[0]).toBeLessThan(
      mockFinishNavigation.mock.invocationCallOrder[0] ?? 0,
    );
  });
});
