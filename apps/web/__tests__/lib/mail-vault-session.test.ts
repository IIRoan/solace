import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { registerAccountKeyRing } from "@workspace/e2ee";

type FakeSession = { userId: string; accountKey: CryptoKey };
let mockSession: FakeSession | null = null;

jest.mock("@/lib/e2ee-session", () => ({
  getActiveE2eeSession: () => mockSession,
}));
jest.mock("@/lib/mail/api-service", () => ({
  mailDemoApiService: {
    getAccountVaultBackup: jest.fn(),
    upsertAccountVaultBackup: jest.fn(),
  },
}));
jest.mock("@/lib/mail/vault-crypto", () => ({
  createEncryptedMailVault: jest.fn(),
  unlockEncryptedMailVault: jest.fn(),
  unlockEncryptedMailVaultWithDerivedKey: jest.fn(),
}));
jest.mock("@/lib/mail/vault-secret", () => ({
  unwrapVaultSecret: async (wrapped: string) =>
    wrapped.replace(/^wrapped:/, ""),
}));
jest.mock("@/lib/mail/vault-storage", () => ({
  getStoredMailVault: jest.fn(async () => null),
  putStoredMailVault: jest.fn(async () => undefined),
}));
jest.mock("@/lib/mail/derived-vault-key-storage", () => ({
  getStoredDerivedVaultKey: async () => null,
  putStoredDerivedVaultKey: jest.fn(async () => undefined),
}));
import { putStoredDerivedVaultKey } from "@/lib/mail/derived-vault-key-storage";
import { createEncryptedMailVault, unlockEncryptedMailVault } from "@/lib/mail/vault-crypto";
import type { UserKeyVault } from "@/lib/mail/types";
import {
  openMailVaultBackup,
  previousPrivateKeysArmored,
  saveMailVaultLabels,
} from "@/lib/mail/mail-vault-session";

const unlockVault = jest.mocked(unlockEncryptedMailVault);
const kdfParams = {
  saltB64: "salt",
  memoryKiB: 8192,
  iterations: 1,
  parallelism: 1,
};
const backupV1 = {
  email: "owner@solace.test",
  vaultVersion: 1,
  encryptedVaultB64: "sealed-v1",
  kdf: "argon2id",
  kdfParams,
  wrappedSecret: "wrapped:old-secret",
  wrapAlgorithm: "e2ee-account-key-v1",
};
const backupV3 = {
  ...backupV1,
  vaultVersion: 3,
  encryptedVaultB64: "sealed-v2",
  wrappedSecret: "wrapped:new-secret",
  wrapAlgorithm: "e2ee-account-key-v2",
};
const vaultV1: UserKeyVault = {
  userId: "user-1",
  email: "owner@solace.test",
  publicKeyArmored: "old-public",
  publicKeyFingerprint: "OLD-FINGERPRINT",
  encryptedPrivateKeyArmored: "old-private",
  kdf: "argon2id",
  kdfParams,
  vaultVersion: 1,
  createdAt: "2026-11-30T12:00:00.000Z",
};
const vaultV3: UserKeyVault = {
  ...vaultV1,
  publicKeyArmored: "pq-public",
  publicKeyFingerprint: "PQ-FINGERPRINT",
  encryptedPrivateKeyArmored: "pq-private",
  vaultVersion: 3,
  previousKeys: [
    {
      publicKeyFingerprint: "OLD-FINGERPRINT",
      privateKeyArmored: "old-protected",
    },
  ],
};

async function startSession(): Promise<FakeSession> {
  const accountKey = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  registerAccountKeyRing(accountKey, []);
  mockSession = { userId: "user-1", accountKey };
  return mockSession;
}

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(() => {
  mockSession = null;
});

describe("openMailVaultBackup", () => {
  it("passes the retained private keys in the committed vault to the reader", async () => {
    await startSession();
    unlockVault.mockResolvedValue(vaultV3);
    const opened = await openMailVaultBackup(backupV3, "user-1");
    expect(previousPrivateKeysArmored(opened.vault)).toEqual(["old-protected"]);
  });

  it("rejects a substituted vault version", async () => {
    await startSession();
    unlockVault.mockResolvedValue(vaultV1);
    await expect(openMailVaultBackup(backupV3, "user-1")).rejects.toThrow(
      "does not match its version",
    );
  });

  it("files the derived key only under the account whose session is still active", async () => {
    await startSession();
    const derivedKey = {} as CryptoKey;
    unlockVault.mockImplementation(
      async (_encrypted, _passphrase, _kdf, onKey) => {
        mockSession = { ...(mockSession as FakeSession), userId: "user-2" };
        onKey?.(derivedKey);
        return vaultV1;
      },
    );
    await expect(openMailVaultBackup(backupV1, "user-1")).rejects.toThrow(
      "session changed",
    );
    expect(putStoredDerivedVaultKey).not.toHaveBeenCalled();

    await startSession();
    unlockVault.mockImplementation(
      async (_encrypted, _passphrase, _kdf, onKey) => {
        onKey?.(derivedKey);
        return vaultV1;
      },
    );
    await openMailVaultBackup(backupV1, "user-1");
    expect(putStoredDerivedVaultKey).toHaveBeenCalledWith("user-1", derivedKey);
  });
});

describe("saveMailVaultLabels", () => {
  it("seals the vault again with the settings it was opened with", async () => {
    await startSession();
    unlockVault.mockResolvedValue(vaultV3);
    jest.mocked(createEncryptedMailVault).mockRejectedValue(new Error("stop here"));
    const opened = await openMailVaultBackup(backupV3, "user-1");
    await expect(saveMailVaultLabels({ opened, change: () => [], accountUserId: "user-1" })).rejects.toThrow("stop here");
    expect(createEncryptedMailVault).toHaveBeenCalledWith(expect.objectContaining({ labels: [] }), expect.any(String), kdfParams);
  });
});
