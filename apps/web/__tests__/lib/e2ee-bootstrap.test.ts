import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { getAccountKeyVersion, registerAccountKeyRing } from "@workspace/e2ee";

jest.mock("../../lib/e2ee-api-service", () => ({
  e2eeApiService: {
    getBootstrap: jest.fn(),
    upsertDevice: jest.fn(),
    upsertPasswordEnvelope: jest.fn(),
    migrateAccountKeys: jest.fn(),
  },
}));

jest.mock("../../lib/e2ee-session", () => ({
  clearActiveE2eeSession: jest.fn(),
  getActiveE2eeSession: jest.fn(),
  setActiveE2eeSession: jest.fn(),
}));

jest.mock("../../lib/e2ee-storage", () => ({
  getStoredE2eeDevice: jest.fn(),
  putStoredE2eeDevice: jest.fn(),
  rememberStoredDeviceEnvelopeSalt: jest.fn(),
}));

jest.mock("../../lib/e2ee-crypto", () => ({
  createPasswordEnvelope: jest.fn(),
  decryptJsonPayload: jest.fn(),
  deriveAuthKey: jest.fn(),
  encryptJsonPayload: jest.fn(),
  exportWrappingPublicKey: jest.fn(),
  generateAccountKey: jest.fn(),
  generateBlindIndexKey: jest.fn(),
  generateDeviceId: jest.fn(),
  generateWrappingKeyPair: jest.fn(),
  generateDeviceWrappingKey: jest.fn(),
  migrateAccountKey: jest.fn(),
  isWebCryptoAvailable: jest.fn(),
  unwrapAccountKey: jest.fn(),
  unwrapBlindIndexKey: jest.fn(),
  unwrapPasswordEnvelope: jest.fn(),
  wrapSymmetricKey: jest.fn(),
}));

jest.mock("../../lib/e2ee-password-cache", () => ({
  clearPendingAuthPassword: jest.fn(),
  peekPendingAuthEmail: jest.fn(),
  peekPendingAuthPassword: jest.fn(),
}));

import { e2eeApiService } from "../../lib/e2ee-api-service";
import {
  clearActiveE2eeSession,
  getActiveE2eeSession,
  setActiveE2eeSession,
} from "../../lib/e2ee-session";
import {
  getStoredE2eeDevice,
  putStoredE2eeDevice,
  rememberStoredDeviceEnvelopeSalt,
} from "../../lib/e2ee-storage";
import {
  createPasswordEnvelope,
  decryptJsonPayload,
  deriveAuthKey,
  encryptJsonPayload,
  exportWrappingPublicKey,
  generateAccountKey,
  generateBlindIndexKey,
  generateDeviceId,
  generateWrappingKeyPair,
  generateDeviceWrappingKey,
  migrateAccountKey,
  isWebCryptoAvailable,
  unwrapAccountKey,
  unwrapBlindIndexKey,
  unwrapPasswordEnvelope,
  wrapSymmetricKey,
} from "../../lib/e2ee-crypto";
import {
  ensureE2eeBootstrap,
  resetE2eeBootstrap,
  storePasswordEnvelopeForActiveSession,
  unlockWithSignInPassword,
} from "../../lib/e2ee-bootstrap";
import {
  clearPendingAuthPassword,
  peekPendingAuthEmail,
  peekPendingAuthPassword,
} from "../../lib/e2ee-password-cache";
import type { E2eeBootstrapResponse } from "../../lib/types/calendar";

type StoredDevice = Awaited<ReturnType<typeof getStoredE2eeDevice>>;
type ActiveSession = ReturnType<typeof getActiveE2eeSession>;

const mockGetBootstrap = e2eeApiService.getBootstrap as jest.MockedFunction<
  typeof e2eeApiService.getBootstrap
>;
const mockUpsertDevice = e2eeApiService.upsertDevice as jest.MockedFunction<
  typeof e2eeApiService.upsertDevice
>;
const mockUpsertPasswordEnvelope =
  e2eeApiService.upsertPasswordEnvelope as jest.MockedFunction<
    typeof e2eeApiService.upsertPasswordEnvelope
  >;
const mockClearActiveE2eeSession =
  clearActiveE2eeSession as jest.MockedFunction<typeof clearActiveE2eeSession>;
const mockGetActiveE2eeSession = getActiveE2eeSession as jest.MockedFunction<
  typeof getActiveE2eeSession
>;
const mockSetActiveE2eeSession = setActiveE2eeSession as jest.MockedFunction<
  typeof setActiveE2eeSession
>;
const mockGetStoredE2eeDevice = getStoredE2eeDevice as jest.MockedFunction<
  typeof getStoredE2eeDevice
>;
const mockPutStoredE2eeDevice = putStoredE2eeDevice as jest.MockedFunction<
  typeof putStoredE2eeDevice
>;
const mockRememberStoredDeviceEnvelopeSalt = jest.mocked(
  rememberStoredDeviceEnvelopeSalt,
);
const mockDecryptJsonPayload = jest.mocked(decryptJsonPayload);
const mockEncryptJsonPayload = jest.mocked(encryptJsonPayload);
const mockCreatePasswordEnvelope =
  createPasswordEnvelope as jest.MockedFunction<typeof createPasswordEnvelope>;
const mockExportWrappingPublicKey =
  exportWrappingPublicKey as jest.MockedFunction<
    typeof exportWrappingPublicKey
  >;
const mockGenerateAccountKey = generateAccountKey as jest.MockedFunction<
  typeof generateAccountKey
>;
const mockGenerateBlindIndexKey = generateBlindIndexKey as jest.MockedFunction<
  typeof generateBlindIndexKey
>;
const mockGenerateDeviceId = generateDeviceId as jest.MockedFunction<
  typeof generateDeviceId
>;
const mockGenerateWrappingKeyPair =
  generateWrappingKeyPair as jest.MockedFunction<
    typeof generateWrappingKeyPair
  >;
const mockIsWebCryptoAvailable = isWebCryptoAvailable as jest.MockedFunction<
  typeof isWebCryptoAvailable
>;
const mockUnwrapAccountKey = unwrapAccountKey as jest.MockedFunction<
  typeof unwrapAccountKey
>;
const mockUnwrapBlindIndexKey = unwrapBlindIndexKey as jest.MockedFunction<
  typeof unwrapBlindIndexKey
>;
const mockUnwrapPasswordEnvelope =
  unwrapPasswordEnvelope as jest.MockedFunction<typeof unwrapPasswordEnvelope>;
const mockWrapSymmetricKey = wrapSymmetricKey as jest.MockedFunction<
  typeof wrapSymmetricKey
>;
const mockClearPendingAuthPassword =
  clearPendingAuthPassword as jest.MockedFunction<
    typeof clearPendingAuthPassword
  >;
const mockPeekPendingAuthPassword =
  peekPendingAuthPassword as jest.MockedFunction<
    typeof peekPendingAuthPassword
  >;
const mockPeekPendingAuthEmail = jest.mocked(peekPendingAuthEmail);
const mockDeriveAuthKey = jest.mocked(deriveAuthKey);
const ENROLLMENT_PROOF = "ak1:synthetic-enrollment-proof";

/** Every value the bootstrap wrote anywhere but the envelope request, so a test can show the proof went nowhere else. */
function writtenOutsideEnvelopeRequest(): string {
  return JSON.stringify([
    mockPutStoredE2eeDevice.mock.calls,
    mockUpsertDevice.mock.calls,
    mockSetActiveE2eeSession.mock.calls,
    mockRememberStoredDeviceEnvelopeSalt.mock.calls,
  ]);
}

function createLocalDeviceRecord(userId: string) {
  return {
    userId,
    deviceId: `device-${userId}`,
    publicKey: `public-${userId}`,
    privateKey: {} as CryptoKey,
    wrappedAccountKey: `wrapped-account-${userId}`,
    wrappedSearchKey: `wrapped-search-${userId}`,
    wrapAlgorithm: "RSA-OAEP-256",
    keyVersion: 1,
    createdAt: "2026-04-22T10:00:00.000Z",
    updatedAt: "2026-04-22T10:00:00.000Z",
  };
}

const passwordEnvelope = {
  id: "password-envelope-1",
  userId: "user-1",
  kdfAlgorithm: "PBKDF2-SHA-256",
  kdfSalt: "salt-1",
  kdfIterations: 310000,
  kdfMemoryKiB: null,
  kdfParallelism: null,
  wrappedAccountKey: "wrapped-account",
  wrappedSearchKey: "wrapped-search",
  wrapAlgorithm: "AES-GCM-256",
  keyVersion: 1,
  createdAt: new Date("2026-04-22T10:00:00.000Z"),
  updatedAt: new Date("2026-04-22T10:00:00.000Z"),
};

function createRemoteBootstrap(userId: string): E2eeBootstrapResponse {
  return {
    algorithms: {
      content: "AES-GCM-256",
      blindIndex: "HMAC-SHA-256",
      wrapping: "RSA-OAEP-256",
      passwordWrapping: "AES-GCM-256",
    },
    devices: [
      {
        id: `remote-${userId}`,
        userId,
        deviceId: `device-${userId}`,
        deviceLabel: `${userId} browser`,
        publicKey: `public-${userId}`,
        publicKeyAlgorithm: "RSA-OAEP-256",
        wrappedAccountKey: `wrapped-account-${userId}`,
        wrappedSearchKey: `wrapped-search-${userId}`,
        wrapAlgorithm: "RSA-OAEP-256",
        keyVersion: 1,
        lastSeenAt: new Date("2026-04-22T10:00:00.000Z"),
        createdAt: new Date("2026-04-22T10:00:00.000Z"),
        updatedAt: new Date("2026-04-22T10:00:00.000Z"),
      },
    ],
    passwordEnvelope: null,
    calendars: [],
  };
}

describe("e2ee bootstrap guards", () => {
  beforeEach(() => {
    resetE2eeBootstrap();
    jest.clearAllMocks();
    mockIsWebCryptoAvailable.mockReturnValue(true);
    jest.mocked(generateDeviceWrappingKey).mockResolvedValue({} as CryptoKey);
    jest.mocked(migrateAccountKey).mockResolvedValue({} as CryptoKey);
    jest
      .mocked(e2eeApiService.migrateAccountKeys)
      .mockResolvedValue({ ...passwordEnvelope, keyVersion: 2 });
    mockGetStoredE2eeDevice.mockImplementation(async (userId: string) =>
      createLocalDeviceRecord(userId),
    );
    mockUnwrapAccountKey.mockResolvedValue({} as CryptoKey);
    mockUnwrapBlindIndexKey.mockResolvedValue({} as CryptoKey);
    mockGenerateWrappingKeyPair.mockResolvedValue({
      publicKey: {} as CryptoKey,
      privateKey: {} as CryptoKey,
    } as CryptoKeyPair);
    mockGenerateAccountKey.mockResolvedValue({} as CryptoKey);
    mockGenerateBlindIndexKey.mockResolvedValue({} as CryptoKey);
    mockExportWrappingPublicKey.mockResolvedValue("public-key");
    mockGenerateDeviceId.mockReturnValue("generated-device");
    mockWrapSymmetricKey.mockResolvedValue("wrapped-key");
    mockPeekPendingAuthPassword.mockReturnValue(null);
    mockPeekPendingAuthEmail.mockReturnValue(null);
    mockDeriveAuthKey.mockResolvedValue(ENROLLMENT_PROOF);
    mockGetActiveE2eeSession.mockReturnValue(null);
    mockCreatePasswordEnvelope.mockResolvedValue({
      kdfAlgorithm: "Argon2id",
      kdfSalt: "salt-1",
      kdfIterations: 3,
      kdfMemoryKiB: 65536,
      kdfParallelism: 4,
      wrappedAccountKey: "wrapped-account",
      wrappedSearchKey: "wrapped-search",
      wrapAlgorithm: "AES-GCM-256",
      keyVersion: 1,
    });
    mockUnwrapPasswordEnvelope.mockResolvedValue({
      accountKey: {} as CryptoKey,
      blindIndexKey: {} as CryptoKey,
    });
    mockUpsertDevice.mockResolvedValue({
      id: "remote-device",
      userId: "user-1",
      deviceId: "generated-device",
      deviceLabel: null,
      publicKey: "public-key",
      publicKeyAlgorithm: "RSA-OAEP-256",
      wrappedAccountKey: "wrapped-key",
      wrappedSearchKey: "wrapped-key",
      wrapAlgorithm: "RSA-OAEP-256",
      keyVersion: 1,
      lastSeenAt: new Date("2026-04-22T10:00:00.000Z"),
      createdAt: new Date("2026-04-22T10:00:00.000Z"),
      updatedAt: new Date("2026-04-22T10:00:00.000Z"),
    });
    mockUpsertPasswordEnvelope.mockResolvedValue({
      id: "password-envelope-1",
      userId: "user-1",
      kdfAlgorithm: "PBKDF2-SHA-256",
      kdfSalt: "salt-1",
      kdfIterations: 310000,
      kdfMemoryKiB: null,
      kdfParallelism: null,
      wrappedAccountKey: "wrapped-account",
      wrappedSearchKey: "wrapped-search",
      wrapAlgorithm: "AES-GCM-256",
      keyVersion: 1,
      createdAt: new Date("2026-04-22T10:00:00.000Z"),
      updatedAt: new Date("2026-04-22T10:00:00.000Z"),
    });
    mockPutStoredE2eeDevice.mockResolvedValue(undefined);
    mockRememberStoredDeviceEnvelopeSalt.mockResolvedValue(undefined);
    mockEncryptJsonPayload.mockResolvedValue({
      version: 1,
      algorithm: "AES-GCM",
      iv: "iv",
      ciphertext: "probe",
    });
    mockDecryptJsonPayload.mockResolvedValue(true);
  });

  it("refuses an older API instead of activating a legacy writer", async () => {
    mockGetStoredE2eeDevice.mockResolvedValue(null);
    mockPeekPendingAuthPassword.mockReturnValue("existing-password");
    mockGetBootstrap.mockResolvedValue({
      ...createRemoteBootstrap("user-1"),
      passwordEnvelope,
    });
    jest
      .mocked(e2eeApiService.migrateAccountKeys)
      .mockRejectedValueOnce({ statusCode: 404 });
    const result = await ensureE2eeBootstrap("user-1");
    expect(result.activated).toBe(false);
    expect(mockPutStoredE2eeDevice).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "does not activate a legacy writer after a migration failure: changed=%s",
    async (changed) => {
      mockGetStoredE2eeDevice.mockResolvedValue(null);
      mockPeekPendingAuthPassword.mockReturnValue("existing-password");
      const bootstrap = {
        ...createRemoteBootstrap("user-1"),
        passwordEnvelope,
      };
      mockGetBootstrap.mockResolvedValueOnce(bootstrap).mockResolvedValueOnce({
        ...bootstrap,
        passwordEnvelope: changed
          ? { ...passwordEnvelope, wrappedAccountKey: "changed-elsewhere" }
          : passwordEnvelope,
      });
      jest
        .mocked(e2eeApiService.migrateAccountKeys)
        .mockRejectedValueOnce({ statusCode: 503 });
      const result = await ensureE2eeBootstrap("user-1");
      expect(result.activated).toBe(false);
      expect(mockPutStoredE2eeDevice).not.toHaveBeenCalled();
      expect(mockGetBootstrap).toHaveBeenLastCalledWith({
        isCurrent: expect.any(Function),
      });
    },
  );

  it.each([
    ["the envelope holds the device's account key", true, "salt-1"],
    ["the device minted a second account key", false, null],
  ])(
    "verifies a restored device key with the sign-in password when %s",
    async (_case, sameKey, salt) => {
      mockPeekPendingAuthPassword.mockReturnValue(
        "correct horse battery staple",
      );
      if (sameKey) {
        mockDecryptJsonPayload.mockResolvedValue(true);
      } else {
        mockDecryptJsonPayload.mockRejectedValue(new Error("OperationError"));
      }
      mockGetBootstrap.mockResolvedValue({
        ...createRemoteBootstrap("user-1"),
        passwordEnvelope,
      });

      await expect(ensureE2eeBootstrap("user-1")).resolves.toEqual(
        expect.objectContaining({ activated: true }),
      );

      expect(mockRememberStoredDeviceEnvelopeSalt).toHaveBeenCalledWith(
        "user-1",
        "device-user-1",
        salt,
      );
    },
  );

  it("unwraps the device's own copy of the keys, never the server's", async () => {
    const remote = createRemoteBootstrap("user-1");
    mockGetBootstrap.mockResolvedValue({
      ...remote,
      devices: remote.devices.map((device) => ({
        ...device,
        wrappedAccountKey: "server-chosen-account-key",
        wrappedSearchKey: "server-chosen-search-key",
      })),
    });

    await expect(ensureE2eeBootstrap("user-1")).resolves.toEqual(
      expect.objectContaining({ activated: true }),
    );

    expect(mockUnwrapAccountKey).toHaveBeenCalledWith(
      "wrapped-account-user-1",
      expect.anything(),
    );
    expect(mockUnwrapBlindIndexKey).toHaveBeenCalledWith(
      "wrapped-search-user-1",
      expect.anything(),
    );
  });

  it.each([
    ["asks a restored session to sign in again when the envelope holds its key", "salt-1", true],
    ["keeps a restored session whose key the envelope is not known to hold", "other-salt", undefined],
  ] as const)("%s", async (_case, envelopeSalt, upgradeRequired) => {
    mockPeekPendingAuthPassword.mockReturnValue(null);
    mockGetStoredE2eeDevice.mockResolvedValue({
      ...createLocalDeviceRecord("user-1"),
      envelopeSalt,
    });
    mockGetBootstrap.mockResolvedValue({
      ...createRemoteBootstrap("user-1"),
      passwordEnvelope,
    });

    const attempt = await ensureE2eeBootstrap("user-1");

    expect(attempt.activated).toBe(true);
    expect(attempt.upgradeRequired).toBe(upgradeRequired);
    expect(e2eeApiService.migrateAccountKeys).not.toHaveBeenCalled();
  });

  it("discards a stale bootstrap result after reset", async () => {
    let resolveBootstrap!: (
      value: ReturnType<typeof createRemoteBootstrap>,
    ) => void;
    mockGetBootstrap.mockReturnValue(
      new Promise((resolve) => {
        resolveBootstrap = resolve;
      }),
    );

    const pendingBootstrap = ensureE2eeBootstrap("user-1");
    resetE2eeBootstrap();
    resolveBootstrap(createRemoteBootstrap("user-1"));

    await expect(pendingBootstrap).resolves.toEqual(
      expect.objectContaining({ activated: false }),
    );
    expect(mockSetActiveE2eeSession).not.toHaveBeenCalled();
    expect(mockClearActiveE2eeSession).toHaveBeenCalled();
  });

  it("does not restore the previous user's keys after an account switch", async () => {
    let resolveFirstBootstrap!: (
      value: ReturnType<typeof createRemoteBootstrap>,
    ) => void;
    mockGetBootstrap
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirstBootstrap = resolve;
        }),
      )
      .mockResolvedValueOnce(createRemoteBootstrap("user-2"));

    const firstBootstrap = ensureE2eeBootstrap("user-1");
    const secondBootstrap = ensureE2eeBootstrap("user-2");

    await expect(secondBootstrap).resolves.toEqual(
      expect.objectContaining({ activated: true }),
    );
    expect(mockSetActiveE2eeSession).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-2", deviceId: "device-user-2" }),
    );

    resolveFirstBootstrap(createRemoteBootstrap("user-1"));

    await expect(firstBootstrap).resolves.toEqual(
      expect.objectContaining({ activated: false }),
    );
    expect(mockSetActiveE2eeSession).toHaveBeenCalledTimes(1);
  });

  it("unlocks with a pending auth password when a password envelope exists", async () => {
    mockGetStoredE2eeDevice.mockResolvedValueOnce(null);
    mockPeekPendingAuthPassword.mockReturnValueOnce(
      "correct horse battery staple",
    );
    mockGetBootstrap.mockResolvedValue({
      ...createRemoteBootstrap("user-1"),
      devices: [],
      passwordEnvelope: {
        id: "password-envelope-1",
        userId: "user-1",
        kdfAlgorithm: "PBKDF2-SHA-256",
        kdfSalt: "salt-1",
        kdfIterations: 310000,
        kdfMemoryKiB: null,
        kdfParallelism: null,
        wrappedAccountKey: "wrapped-account",
        wrappedSearchKey: "wrapped-search",
        wrapAlgorithm: "AES-GCM-256",
        keyVersion: 1,
        createdAt: new Date("2026-04-22T10:00:00.000Z"),
        updatedAt: new Date("2026-04-22T10:00:00.000Z"),
      },
    });

    const result = await ensureE2eeBootstrap("user-1");

    expect(result).toEqual(expect.objectContaining({ activated: true }));
    expect(mockUnwrapPasswordEnvelope).toHaveBeenCalledWith(
      "correct horse battery staple",
      expect.objectContaining({ kdfSalt: "salt-1" }),
    );
    expect(mockPutStoredE2eeDevice).toHaveBeenCalledWith(
      expect.objectContaining({ envelopeSalt: "salt-1" }),
    );
    expect(mockUpsertDevice).toHaveBeenCalledWith(
      expect.not.objectContaining({ deviceLabel: expect.anything() }),
      expect.objectContaining({ isCurrent: expect.any(Function) }),
    );
    const registered = mockUpsertDevice.mock.calls[0]?.[0];
    expect(registered).not.toHaveProperty("wrappedAccountKey");
    expect(registered).not.toHaveProperty("wrappedSearchKey");
    expect(mockPutStoredE2eeDevice).toHaveBeenCalledWith(
      expect.objectContaining({
        wrappedAccountKey: "wrapped-key",
        wrappedSearchKey: "wrapped-key",
      }),
    );
    expect(mockClearPendingAuthPassword).toHaveBeenCalled();
  });

  it("opens a version 1 envelope an earlier web client wrapped with the trimmed password, then rewraps it with the exact one", async () => {
    const spaced = "  spaced sign-in password  ";
    mockGetStoredE2eeDevice.mockResolvedValue(null);
    mockPeekPendingAuthPassword.mockReturnValue(spaced);
    mockUnwrapPasswordEnvelope.mockImplementation(
      async (password, envelope) => {
        if (password !== (envelope.keyVersion === 1 ? spaced.trim() : spaced))
          throw new Error("wrong password");
        return { accountKey: {} as CryptoKey, blindIndexKey: {} as CryptoKey };
      },
    );
    mockGetBootstrap.mockResolvedValue({
      ...createRemoteBootstrap("user-1"),
      devices: [],
      passwordEnvelope,
    });

    await expect(ensureE2eeBootstrap("user-1")).resolves.toEqual(
      expect.objectContaining({ activated: true }),
    );

    expect(mockUnwrapPasswordEnvelope).toHaveBeenCalledWith(
      spaced.trim(),
      expect.objectContaining({ keyVersion: 1 }),
    );
    expect(mockCreatePasswordEnvelope).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      spaced,
    );
    expect(mockCreatePasswordEnvelope).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      spaced.trim(),
    );
  });

  it("never opens a version 2 envelope with the trimmed password", async () => {
    const spaced = "  spaced sign-in password  ";
    mockGetStoredE2eeDevice.mockResolvedValue(null);
    mockPeekPendingAuthPassword.mockReturnValue(spaced);
    mockUnwrapPasswordEnvelope.mockImplementation(async (password) => {
      if (password !== spaced.trim()) throw new Error("wrong password");
      return { accountKey: {} as CryptoKey, blindIndexKey: {} as CryptoKey };
    });
    mockGetBootstrap.mockResolvedValue({
      ...createRemoteBootstrap("user-1"),
      devices: [],
      passwordEnvelope: { ...passwordEnvelope, keyVersion: 2 },
    });

    await expect(ensureE2eeBootstrap("user-1")).resolves.toEqual(
      expect.objectContaining({ activated: false, passwordUnlockFailed: true }),
    );
    expect(mockUnwrapPasswordEnvelope).toHaveBeenCalledTimes(1);
    expect(mockUnwrapPasswordEnvelope).toHaveBeenCalledWith(
      spaced,
      expect.anything(),
    );
    expect(mockUpsertDevice).not.toHaveBeenCalled();
  });

  it("does not mint a new device when the sign-in password fails to unwrap", async () => {
    mockGetStoredE2eeDevice.mockResolvedValueOnce(null);
    mockPeekPendingAuthPassword.mockReturnValueOnce("wrong-password");
    mockUnwrapPasswordEnvelope.mockRejectedValueOnce(
      new Error("decryption failed"),
    );
    mockGetBootstrap.mockResolvedValue({
      ...createRemoteBootstrap("user-1"),
      devices: [],
      passwordEnvelope: {
        id: "password-envelope-1",
        userId: "user-1",
        kdfAlgorithm: "PBKDF2-SHA-256",
        kdfSalt: "salt-1",
        kdfIterations: 310000,
        kdfMemoryKiB: null,
        kdfParallelism: null,
        wrappedAccountKey: "wrapped-account",
        wrappedSearchKey: "wrapped-search",
        wrapAlgorithm: "AES-GCM-256",
        keyVersion: 1,
        createdAt: new Date("2026-04-22T10:00:00.000Z"),
        updatedAt: new Date("2026-04-22T10:00:00.000Z"),
      },
    });

    const result = await ensureE2eeBootstrap("user-1");

    expect(result).toEqual(
      expect.objectContaining({
        activated: false,
        passwordUnlockFailed: true,
      }),
    );
    expect(mockGenerateAccountKey).not.toHaveBeenCalled();
    expect(mockSetActiveE2eeSession).not.toHaveBeenCalled();
  });

  it("does not report a wrong password when only the device upload fails", async () => {
    mockGetStoredE2eeDevice.mockResolvedValueOnce(null);
    mockPeekPendingAuthPassword.mockReturnValueOnce(
      "correct horse battery staple",
    );
    mockUpsertDevice.mockRejectedValueOnce(new Error("offline"));
    mockGetBootstrap.mockResolvedValue({
      ...createRemoteBootstrap("user-1"),
      devices: [],
      passwordEnvelope: {
        id: "password-envelope-1",
        userId: "user-1",
        kdfAlgorithm: "PBKDF2-SHA-256",
        kdfSalt: "salt-1",
        kdfIterations: 310000,
        kdfMemoryKiB: null,
        kdfParallelism: null,
        wrappedAccountKey: "wrapped-account",
        wrappedSearchKey: "wrapped-search",
        wrapAlgorithm: "AES-GCM-256",
        keyVersion: 1,
        createdAt: new Date("2026-04-22T10:00:00.000Z"),
        updatedAt: new Date("2026-04-22T10:00:00.000Z"),
      },
    });

    const result = await ensureE2eeBootstrap("user-1");

    expect(result.passwordUnlockFailed).toBeUndefined();
    expect(result.bootstrap).toBeNull();
  });

  it("uploads a new account's envelope before its first device, so an interrupted start cannot strand the keys", async () => {
    mockPeekPendingAuthPassword.mockReturnValue("fresh-sign-in");
    mockGetStoredE2eeDevice.mockResolvedValue(null);
    mockGetBootstrap.mockResolvedValue({
      ...createRemoteBootstrap("user-1"),
      devices: [],
      passwordEnvelope: null,
    });

    await expect(ensureE2eeBootstrap("user-1")).resolves.toEqual(
      expect.objectContaining({ activated: true }),
    );

    expect(mockCreatePasswordEnvelope).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "fresh-sign-in",
    );
    expect(mockUpsertPasswordEnvelope.mock.invocationCallOrder[0]).toBeLessThan(
      mockUpsertDevice.mock.invocationCallOrder[0] ?? 0,
    );
    expect(mockClearPendingAuthPassword).toHaveBeenCalled();
  });

  it("proves a new account's first envelope with the exact sign-in password and keeps the proof only in that request", async () => {
    mockPeekPendingAuthPassword.mockReturnValue(" exact sign-in password ");
    mockPeekPendingAuthEmail.mockReturnValue("owner@solace.test");
    mockGetStoredE2eeDevice.mockResolvedValue(null);
    mockGetBootstrap.mockResolvedValue({
      ...createRemoteBootstrap("user-1"),
      devices: [],
      passwordEnvelope: null,
    });

    await expect(ensureE2eeBootstrap("user-1")).resolves.toEqual(
      expect.objectContaining({ activated: true }),
    );

    expect(mockDeriveAuthKey).toHaveBeenCalledWith(
      " exact sign-in password ",
      "owner@solace.test",
    );
    expect(mockCreatePasswordEnvelope).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      " exact sign-in password ",
    );
    expect(mockUpsertPasswordEnvelope).toHaveBeenCalledWith(
      expect.objectContaining({
        createOnly: true,
        enrollmentAuthKey: ENROLLMENT_PROOF,
      }),
      expect.anything(),
    );
    expect(writtenOutsideEnvelopeRequest()).not.toContain(ENROLLMENT_PROOF);
  });

  it.each([
    ["a password", "fresh-sign-in", false],
    ["a passkey", null, false],
    ["a password", "fresh-sign-in", true],
    ["a passkey", null, true],
  ])(
    "mints no replacement keys after %s sign-in while a recovery kit holds the account's keys (other device: %s)",
    async (_method, password, otherDevice) => {
      mockPeekPendingAuthPassword.mockReturnValue(password);
      mockPeekPendingAuthEmail.mockReturnValue(
        password ? "owner@solace.test" : null,
      );
      mockGetStoredE2eeDevice.mockResolvedValue(null);
      const remote = createRemoteBootstrap("user-1");
      mockGetBootstrap.mockResolvedValue({
        ...remote,
        devices: otherDevice ? remote.devices : [],
        passwordEnvelope: null,
        recoveryKitRequired: true,
      });

      await expect(ensureE2eeBootstrap("user-1")).resolves.toEqual(
        expect.objectContaining({ activated: false, recoveryNeeded: true }),
      );

      expect(mockGenerateAccountKey).not.toHaveBeenCalled();
      expect(mockCreatePasswordEnvelope).not.toHaveBeenCalled();
      expect(mockUpsertPasswordEnvelope).not.toHaveBeenCalled();
      expect(mockUpsertDevice).not.toHaveBeenCalled();
      expect(mockPutStoredE2eeDevice).not.toHaveBeenCalled();
      expect(mockSetActiveE2eeSession).not.toHaveBeenCalled();
    },
  );

  it("stores a password envelope for the active session", async () => {
    mockGetActiveE2eeSession.mockReturnValue({
      userId: "user-1",
      deviceId: "device-user-1",
      accountKey: {} as CryptoKey,
      blindIndexKey: {} as CryptoKey,
      activatedAt: new Date("2026-04-22T10:00:00.000Z"),
    });

    await expect(
      storePasswordEnvelopeForActiveSession(
        "user-1",
        "correct horse battery staple",
      ),
    ).resolves.toBe(true);

    expect(mockCreatePasswordEnvelope).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "correct horse battery staple",
    );
    expect(mockUpsertPasswordEnvelope).toHaveBeenCalledWith(
      expect.objectContaining({ kdfSalt: "salt-1" }),
      expect.objectContaining({ isCurrent: expect.any(Function) }),
    );
    expect(mockRememberStoredDeviceEnvelopeSalt).toHaveBeenCalledWith(
      "user-1",
      "device-user-1",
      "salt-1",
    );
    expect(mockClearPendingAuthPassword).toHaveBeenCalled();
  });

  it("keeps local envelope continuity when an automatic rewrap conflicts", async () => {
    mockGetActiveE2eeSession.mockReturnValue({ userId: "user-1", deviceId: "device-user-1", accountKey: {} as CryptoKey, blindIndexKey: {} as CryptoKey, activatedAt: new Date() });
    mockUpsertPasswordEnvelope.mockRejectedValue({ statusCode: 409, message: "Envelope changed" });
    await expect(storePasswordEnvelopeForActiveSession("user-1", "synthetic-password", { createOnly: false, expected: passwordEnvelope })).rejects.toMatchObject({ statusCode: 409 });
    expect(mockUpsertPasswordEnvelope).toHaveBeenCalledWith(expect.objectContaining({ expectedKdfSalt: passwordEnvelope.kdfSalt, expectedWrappedAccountKey: passwordEnvelope.wrappedAccountKey }), expect.anything());
    expect(mockRememberStoredDeviceEnvelopeSalt).not.toHaveBeenCalled();
  });
});

describe("unlockWithSignInPassword", () => {
  beforeEach(() => {
    resetE2eeBootstrap();
    jest.clearAllMocks();
    mockDecryptJsonPayload.mockResolvedValue(true);
    mockEncryptJsonPayload.mockResolvedValue({
      version: 1,
      algorithm: "AES-GCM",
      iv: "iv",
      ciphertext: "probe",
    });
    const legacy = {} as CryptoKey;
    const current = {} as CryptoKey;
    registerAccountKeyRing(current, [legacy]);
    mockIsWebCryptoAvailable.mockReturnValue(true);
    jest.mocked(generateDeviceWrappingKey).mockResolvedValue({} as CryptoKey);
    jest.mocked(migrateAccountKey).mockResolvedValue(current);
    jest.mocked(e2eeApiService.migrateAccountKeys).mockResolvedValue({
      ...passwordEnvelope,
      kdfAlgorithm: "Argon2id",
      kdfSalt: "salt-2",
      kdfIterations: 3,
      kdfMemoryKiB: 65536,
      kdfParallelism: 4,
      keyVersion: 2,
    });
    mockGetStoredE2eeDevice.mockResolvedValue(null);
    mockGetActiveE2eeSession.mockReturnValue(null);
    mockPeekPendingAuthPassword.mockReturnValue("correct horse battery staple");
    mockUnwrapPasswordEnvelope.mockImplementation(
      async (_password, envelope) => ({
        accountKey: envelope.keyVersion === 2 ? current : legacy,
        blindIndexKey: {} as CryptoKey,
      }),
    );
    mockGenerateWrappingKeyPair.mockResolvedValue({
      publicKey: {} as CryptoKey,
      privateKey: {} as CryptoKey,
    } as CryptoKeyPair);
    mockExportWrappingPublicKey.mockResolvedValue("public-key");
    mockWrapSymmetricKey.mockResolvedValue("wrapped-key");
    mockGenerateDeviceId.mockReturnValue("generated-device");
    mockPutStoredE2eeDevice.mockResolvedValue(undefined);
    const remoteDevice = createRemoteBootstrap("user-1").devices[0];
    mockUpsertDevice.mockImplementation(async (input) => {
      if (!remoteDevice) throw new Error("The fixture has a device.");
      return { ...remoteDevice, deviceId: input.deviceId };
    });
    mockUpsertPasswordEnvelope.mockImplementation(async (input) => ({
      ...passwordEnvelope,
      ...input,
      kdfMemoryKiB: input.kdfMemoryKiB ?? null,
      kdfParallelism: input.kdfParallelism ?? null,
    }));
    mockCreatePasswordEnvelope.mockImplementation(async (key) => ({
      kdfAlgorithm: "Argon2id",
      kdfSalt: "salt-2",
      kdfIterations: 3,
      kdfMemoryKiB: 65536,
      kdfParallelism: 4,
      wrappedAccountKey: "wrapped-account",
      wrappedSearchKey: "wrapped-search",
      wrapAlgorithm: "AES-GCM-256",
      keyVersion: getAccountKeyVersion(key),
    }));
    mockRememberStoredDeviceEnvelopeSalt.mockResolvedValue(undefined);
  });

  it("does nothing without a sign-in password", async () => {
    mockPeekPendingAuthPassword.mockReturnValue(null);

    await expect(unlockWithSignInPassword("user-1")).resolves.toBeNull();
    expect(mockGetBootstrap).not.toHaveBeenCalled();
    expect(mockUpsertPasswordEnvelope).not.toHaveBeenCalled();
  });

  it.each([
    [
      "upgrades a PBKDF2-wrapped legacy root",
      { kdfAlgorithm: "PBKDF2-SHA-256", kdfIterations: 600000 },
      1,
    ],
    [
      "upgrades an Argon2id-wrapped legacy root",
      {
        kdfAlgorithm: "Argon2id",
        kdfIterations: 3,
        kdfMemoryKiB: 65536,
        kdfParallelism: 4,
      },
      1,
    ],
    [
      "keeps a current root with an Argon2id envelope",
      {
        kdfAlgorithm: "Argon2id",
        kdfIterations: 3,
        kdfMemoryKiB: 65536,
        kdfParallelism: 4,
      },
      2,
    ],
  ] as const)("%s", async (_case, kdf, keyVersion) => {
    let stored: StoredDevice | null = null;
    mockGetStoredE2eeDevice.mockImplementation(async () => stored);
    mockPutStoredE2eeDevice.mockImplementation(async (record) => {
      stored = record;
    });
    let active: ActiveSession | null = null;
    mockSetActiveE2eeSession.mockImplementation((session) => {
      active = session;
    });
    mockGetActiveE2eeSession.mockImplementation(() => active);
    mockGetBootstrap.mockResolvedValue({
      ...createRemoteBootstrap("other-device"),
      passwordEnvelope: { ...passwordEnvelope, ...kdf, keyVersion },
    });
    await expect(unlockWithSignInPassword("user-1")).resolves.toBeNull();
    expect(e2eeApiService.migrateAccountKeys).toHaveBeenCalledTimes(
      keyVersion === 1 ? 1 : 0,
    );
    expect(mockUpsertPasswordEnvelope).not.toHaveBeenCalled();
    expect(mockPutStoredE2eeDevice).toHaveBeenCalledWith(
      expect.objectContaining({
        keyVersion: 2,
        envelopeSalt: keyVersion === 1 ? "salt-2" : passwordEnvelope.kdfSalt,
      }),
    );
  });

  it("does not rewrap when the device key is not the envelope's", async () => {
    mockGetStoredE2eeDevice.mockResolvedValue({
      ...createLocalDeviceRecord("user-1"),
      envelopeSalt: "other-salt",
    });
    mockUnwrapAccountKey.mockResolvedValue({} as CryptoKey);
    mockUnwrapBlindIndexKey.mockResolvedValue({} as CryptoKey);
    mockEncryptJsonPayload.mockResolvedValue({
      version: 1,
      algorithm: "AES-GCM",
      iv: "iv",
      ciphertext: "probe",
    });
    mockDecryptJsonPayload.mockRejectedValue(new Error("OperationError"));
    mockGetBootstrap.mockResolvedValue({
      ...createRemoteBootstrap("user-1"),
      passwordEnvelope,
    });
    mockGetActiveE2eeSession.mockReturnValue({
      userId: "user-1",
      deviceId: "device-user-1",
      accountKey: {} as CryptoKey,
      blindIndexKey: {} as CryptoKey,
      activatedAt: new Date("2026-04-22T10:00:00.000Z"),
    });

    await expect(unlockWithSignInPassword("user-1")).resolves.toBeNull();

    expect(mockRememberStoredDeviceEnvelopeSalt).toHaveBeenCalledWith(
      "user-1",
      "device-user-1",
      null,
    );
    expect(mockUpsertPasswordEnvelope).not.toHaveBeenCalled();
  });

  it("opens the envelope and stores a device key before the login page navigates away", async () => {
    mockGetBootstrap.mockResolvedValue({
      ...createRemoteBootstrap("other-device"),
      passwordEnvelope,
    });

    await expect(unlockWithSignInPassword("user-1")).resolves.toBeNull();

    expect(mockUnwrapPasswordEnvelope).toHaveBeenCalledWith(
      "correct horse battery staple",
      passwordEnvelope,
    );
    expect(mockPutStoredE2eeDevice).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        deviceId: "generated-device",
      }),
    );
    expect(mockSetActiveE2eeSession).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
    );
  });

  it("reports an envelope the password the server just accepted cannot open", async () => {
    mockUnwrapPasswordEnvelope.mockRejectedValue(new Error("OperationError"));
    mockGetBootstrap.mockResolvedValue({
      ...createRemoteBootstrap("other-device"),
      passwordEnvelope,
    });

    await expect(unlockWithSignInPassword("user-1")).resolves.toBe(
      "cannot-open",
    );
    expect(mockPutStoredE2eeDevice).not.toHaveBeenCalled();
  });

  it("wraps the keys of a browser that holds the only copy with the sign-in password", async () => {
    mockGetStoredE2eeDevice.mockResolvedValue(
      createLocalDeviceRecord("user-1"),
    );
    mockUnwrapAccountKey.mockResolvedValue({} as CryptoKey);
    mockUnwrapBlindIndexKey.mockResolvedValue({} as CryptoKey);
    mockGetBootstrap.mockResolvedValue({
      ...createRemoteBootstrap("user-1"),
      passwordEnvelope: null,
    });
    mockGetActiveE2eeSession.mockReturnValue({
      userId: "user-1",
      deviceId: "device-user-1",
      accountKey: {} as CryptoKey,
      blindIndexKey: {} as CryptoKey,
      activatedAt: new Date("2026-04-22T10:00:00.000Z"),
    });

    await expect(unlockWithSignInPassword("user-1")).resolves.toBeNull();

    expect(mockCreatePasswordEnvelope).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "correct horse battery staple",
    );
    expect(mockUpsertPasswordEnvelope).toHaveBeenCalled();
  });

  it("still enrolls the original keys this browser holds while a recovery kit exists, proving the sign-in password", async () => {
    mockGetStoredE2eeDevice.mockResolvedValue(
      createLocalDeviceRecord("user-1"),
    );
    mockUnwrapAccountKey.mockResolvedValue({} as CryptoKey);
    mockUnwrapBlindIndexKey.mockResolvedValue({} as CryptoKey);
    mockGetBootstrap.mockResolvedValue({
      ...createRemoteBootstrap("user-1"),
      passwordEnvelope: null,
      recoveryKitRequired: true,
    });
    mockGetActiveE2eeSession.mockReturnValue({
      userId: "user-1",
      deviceId: "device-user-1",
      accountKey: {} as CryptoKey,
      blindIndexKey: {} as CryptoKey,
      activatedAt: new Date("2026-04-22T10:00:00.000Z"),
    });
    mockPeekPendingAuthEmail.mockReturnValue("owner@solace.test");
    mockDeriveAuthKey.mockResolvedValue(ENROLLMENT_PROOF);

    await expect(unlockWithSignInPassword("user-1")).resolves.toBeNull();

    expect(mockGenerateAccountKey).not.toHaveBeenCalled();
    expect(mockDeriveAuthKey).toHaveBeenCalledWith(
      "correct horse battery staple",
      "owner@solace.test",
    );
    expect(mockUpsertPasswordEnvelope).toHaveBeenCalledWith(
      expect.objectContaining({
        createOnly: true,
        enrollmentAuthKey: ENROLLMENT_PROOF,
        keyVersion: 1,
      }),
      expect.anything(),
    );
    expect(writtenOutsideEnvelopeRequest()).not.toContain(ENROLLMENT_PROOF);
  });

  it("never locks on a network failure", async () => {
    mockGetBootstrap.mockRejectedValue(new Error("offline"));

    await expect(unlockWithSignInPassword("user-1")).resolves.toBeNull();
  });
});
