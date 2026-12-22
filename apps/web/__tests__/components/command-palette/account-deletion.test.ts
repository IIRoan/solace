import { beforeEach, expect, it, jest } from "@jest/globals";
import type { QueryClient } from "@tanstack/react-query";

const mockDeleteAccount = jest.fn<(request: unknown) => Promise<void>>();
const mockClearLocalState = jest.fn<() => Promise<void>>();
const mockDeleteStoredDevice = jest.fn<(userId: string) => Promise<void>>();

jest.mock("@/lib/auth-client", () => ({ authClient: {} }));
jest.mock("@/lib/auth-local-state", () => ({
  signOutAndClearLocalState: () => mockClearLocalState(),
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
    deleteAccount: (request: unknown) => mockDeleteAccount(request),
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
  mockDeleteAccount.mockResolvedValue(undefined);
  mockClearLocalState.mockResolvedValue(undefined);
  mockDeleteStoredDevice.mockResolvedValue(undefined);
});

it("proves the owner with the derived auth key, never the password, then forgets the account here", async () => {
  await persistAccountDeletion(input);
  expect(mockDeleteAccount).toHaveBeenCalledWith(proof);
  expect(clear).toHaveBeenCalled();
  expect(mockClearLocalState).toHaveBeenCalled();
  expect(mockDeleteStoredDevice).toHaveBeenCalledWith("user-1");
});

it("leaves when the session ended, but keeps a key only an existing account could still need", async () => {
  mockDeleteAccount.mockRejectedValue(apiError(401, "Unauthorized access"));
  await expect(persistAccountDeletion(input)).resolves.toBeUndefined();
  expect(clear).toHaveBeenCalled();
  expect(mockClearLocalState).toHaveBeenCalled();
  expect(mockDeleteStoredDevice).not.toHaveBeenCalled();
});

it("still leaves when the device key cannot be removed", async () => {
  mockDeleteStoredDevice.mockRejectedValue(new Error("IndexedDB unavailable"));
  await expect(persistAccountDeletion(input)).resolves.toBeUndefined();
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
  expect(mockDeleteAccount).toHaveBeenLastCalledWith(proof);
  expect(onDeleted).toHaveBeenCalledTimes(1);
});
