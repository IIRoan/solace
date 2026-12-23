import { beforeEach, expect, it, jest } from "@jest/globals";
import type { QueryClient } from "@tanstack/react-query";

const mockDeleteAccount = jest.fn<(userId: string, request: unknown) => Promise<{ confirmed: boolean }>>();
const mockClearLocalState = jest.fn<() => Promise<void>>();
const mockDeleteStoredDevice = jest.fn<(userId: string) => Promise<void>>();
const mockFinishNavigation = jest.fn<() => void>();
const mockBeginNavigation = jest.fn<(href: string) => () => void>();
const mockLeaveNotice = jest.fn<(notice: string) => void>();

jest.mock("@/lib/auth-client", () => ({ authClient: {} }));
jest.mock("@/lib/auth-local-state", () => ({
  signOutAndClearLocalState: () => mockClearLocalState(),
}));
jest.mock("@/lib/auth-navigation", () => ({
  beginAuthNavigation: (href: string) => mockBeginNavigation(href),
}));
jest.mock("@/lib/departure-notice", () => ({
  leaveDepartureNotice: (notice: string) => mockLeaveNotice(notice),
}));
jest.mock("@/lib/e2ee-api-service", () => ({ e2eeApiService: {} }));
jest.mock("@/lib/e2ee-crypto", () => ({
  createPasswordEnvelope: jest.fn(),
  deriveAuthKey: async (password: string, email: string) =>
    `derived:${email}:${password.length}`,
}));
jest.mock("@/lib/e2ee-payloads", () => ({ getEncryptionSession: jest.fn() }));
jest.mock("@/lib/e2ee-storage", () => ({
  deleteStoredE2eeDevice: (userId: string) => mockDeleteStoredDevice(userId),
  rememberStoredDeviceEnvelopeSalt: jest.fn(),
}));
jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: {
    deleteAccount: (userId: string, request: unknown) => mockDeleteAccount(userId, request),
  },
}));
jest.mock("@workspace/logger", () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

import { persistAccountDeletion } from "@/components/command-palette/command-palette-actions";
import { runMailAccountDeletion } from "@/components/mail/mail-command-palette-actions";

const clear = jest.fn();
const input = {
  queryClient: { clear } as Partial<QueryClient> as QueryClient,
  userId: "user-1",
  email: "person@solace.test",
  password: "synthetic password",
};
const proof = { currentPassword: "derived:person@solace.test:18" };
const apiError = (statusCode: number, message: string) => ({
  error: "Error",
  message,
  statusCode,
});

beforeEach(() => {
  jest.resetAllMocks();
  mockDeleteAccount.mockResolvedValue({ confirmed: true });
  mockClearLocalState.mockResolvedValue(undefined);
  mockDeleteStoredDevice.mockResolvedValue(undefined);
  mockBeginNavigation.mockReturnValue(mockFinishNavigation);
});

it("proves the owner with the derived auth key, never the password, then forgets the account here", async () => {
  await persistAccountDeletion(input);
  expect(mockDeleteAccount).toHaveBeenCalledWith("user-1", proof);
  expect(clear).toHaveBeenCalled();
  expect(mockClearLocalState).toHaveBeenCalled();
  expect(mockDeleteStoredDevice).toHaveBeenCalledWith("user-1");
  expect(mockLeaveNotice.mock.calls).toEqual([["Your account is deleted."]]);
});

it("never presents an ended session as a deletion, and keeps a key the account may still need", async () => {
  mockDeleteAccount.mockResolvedValue({ confirmed: false });
  await persistAccountDeletion(input);
  expect(clear).toHaveBeenCalled();
  expect(mockClearLocalState).toHaveBeenCalled();
  expect(mockDeleteStoredDevice).not.toHaveBeenCalled();
  expect(mockBeginNavigation.mock.calls).toEqual([["/login"]]);
  expect(mockLeaveNotice.mock.calls).toEqual([
    ["Your session ended before Solace could confirm the deletion. Sign in to check."],
  ]);
  expect(mockFinishNavigation).toHaveBeenCalledTimes(1);
});

it("reserves the way out before the session ends, and leaves only once this browser is cleared", async () => {
  mockClearLocalState.mockImplementation(async () => {
    expect(mockBeginNavigation).toHaveBeenCalledWith("/");
  });
  mockDeleteStoredDevice.mockImplementation(async () => {
    expect(mockFinishNavigation).not.toHaveBeenCalled();
  });
  await persistAccountDeletion(input);
  expect(mockDeleteStoredDevice).toHaveBeenCalled();
  expect(mockFinishNavigation).toHaveBeenCalledTimes(1);
});

it.each([mockClearLocalState, mockDeleteStoredDevice])("says how to clear the browser when Solace could not", async (step) => {
  step.mockRejectedValue(new Error("IndexedDB unavailable"));
  await expect(persistAccountDeletion(input)).resolves.toBeUndefined();
  expect(mockLeaveNotice.mock.calls).toEqual([
    ["Your account is deleted. Some data may still be in this browser. Clear this site's data in your browser to remove it."],
  ]);
  expect(mockFinishNavigation).toHaveBeenCalledTimes(1);
});

it.each([
  apiError(400, "Incorrect password"),
  apiError(503, "Your account is being deleted."),
  apiError(404, "Not Found"),
])("keeps the session and reports $statusCode $message", async (refusal) => {
  mockDeleteAccount.mockRejectedValue(refusal);
  await expect(persistAccountDeletion(input)).rejects.toBe(refusal);
  expect(clear).not.toHaveBeenCalled();
  expect(mockClearLocalState).not.toHaveBeenCalled();
  expect(mockDeleteStoredDevice).not.toHaveBeenCalled();
  expect(mockBeginNavigation).not.toHaveBeenCalled();
  expect(mockLeaveNotice).not.toHaveBeenCalled();
});

it.each([{ email: null }, { userId: null }])("asks nothing of the server without a session: %p", async (missing) => {
  await expect(persistAccountDeletion({ ...input, ...missing })).rejects.toThrow(
    "Your session is unavailable. Reload the page and try again.",
  );
  expect(mockDeleteAccount).not.toHaveBeenCalled();
});

it("passes the typed password on from the mail settings menu and leaves only once deleted", async () => {
  const setBusy = jest.fn();
  const onDeleted = jest.fn();
  mockDeleteAccount.mockRejectedValueOnce(apiError(400, "Incorrect password"));
  await expect(runMailAccountDeletion({ ...input, setBusy, onDeleted })).rejects.toMatchObject({
    message: "Incorrect password",
  });
  expect(onDeleted).not.toHaveBeenCalled();
  expect(setBusy).toHaveBeenLastCalledWith(false);
  await runMailAccountDeletion({ ...input, setBusy, onDeleted });
  expect(mockDeleteAccount).toHaveBeenLastCalledWith("user-1", proof);
  expect(onDeleted).toHaveBeenCalledTimes(1);
});
