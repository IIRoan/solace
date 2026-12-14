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

jest.mock("@workspace/logger", () => ({
  createLogger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));
jest.mock("@/lib/e2ee-session", () => {
  const listeners: (() => void)[] = [];
  return {
    getActiveE2eeSession: () => mockSession,
    subscribeActiveE2eeSession: (listener: () => void) => {
      listeners.push(listener);
      return () => undefined;
    },
    mockNotifySessionChange: () => {
      for (const listener of listeners) listener();
    },
  };
});
jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: { getEncryptionMigrationStatus: jest.fn() },
}));
jest.mock("@/lib/mail/api-service", () => ({
  mailDemoApiService: {
    getAccountStatus: jest.fn(),
    getAccountVaultBackup: jest.fn(),
    rotateMailKey: jest.fn(),
    upsertAccountVaultBackup: jest.fn(),
  },
}));
jest.mock("@/lib/mail/vault-crypto", () => ({
  createEncryptedMailVault: jest.fn(async () => ({
    encryptedVaultB64: "sealed-v2",
    kdf: "argon2id",
    kdfParams: {
      saltB64: "salt",
      memoryKiB: 8192,
      iterations: 1,
      parallelism: 1,
    },
  })),
  unlockEncryptedMailVault: jest.fn(),
  unlockEncryptedMailVaultWithDerivedKey: jest.fn(),
}));
jest.mock("@/lib/mail/vault-secret", () => ({
  generateVaultSecret: () => "new-secret",
  unwrapVaultSecret: async (wrapped: string) =>
    wrapped.replace(/^wrapped:/, ""),
  wrapVaultSecret: async (secret: string) => `wrapped:${secret}`,
}));
jest.mock("@/lib/mail/vault-storage", () => ({
  getStoredMailVault: jest.fn(async () => null),
  putStoredMailVault: jest.fn(async () => undefined),
}));
jest.mock("@/lib/mail/derived-vault-key-storage", () => ({
  getStoredDerivedVaultKey: async () => null,
  putStoredDerivedVaultKey: jest.fn(async () => undefined),
}));
jest.mock("@/lib/mail/worker-client", () => ({
  mailCryptoWorkerClient: {
    supportsPostQuantumMailKeys: async () => true,
    supportsPostQuantumMailSignatures: async () => true,
    rekeyMailVault: async () => ({
      publicKeyArmored: "pq-public",
      privateKeyArmored: "pq-private",
      fingerprint: "PQ-FINGERPRINT",
      previousKeys: [
        {
          publicKeyFingerprint: "OLD-FINGERPRINT",
          privateKeyArmored: "old-protected",
        },
      ],
    }),
  },
}));

import { calendarApiService } from "@/lib/calendar-api-service";
import { mailDemoApiService } from "@/lib/mail/api-service";
import { putStoredDerivedVaultKey } from "@/lib/mail/derived-vault-key-storage";
import { unlockEncryptedMailVault } from "@/lib/mail/vault-crypto";
import type { UserKeyVault } from "@/lib/mail/types";
import {
  ensureMailKeyUpgraded,
  openMailVaultBackup,
  openNewerUpgradedVault,
  recheckMailKeyUpgrade,
  subscribeMailKeyUpgrade,
} from "@/lib/mail/mail-vault-session";

const { mockNotifySessionChange: notifySessionChange } = jest.requireMock<{
  mockNotifySessionChange: () => void;
}>("@/lib/e2ee-session");
const migrationStatus = jest.mocked(
  calendarApiService.getEncryptionMigrationStatus,
);
const vaultBackup = jest.mocked(mailDemoApiService.getAccountVaultBackup);
const rotate = jest.mocked(mailDemoApiService.rotateMailKey);
const unlockVault = jest.mocked(unlockEncryptedMailVault);
const kdfParams = {
  saltB64: "salt",
  memoryKiB: 8192,
  iterations: 1,
  parallelism: 1,
};
const pending = {
  accountKeyVersion: 2,
  mailKeyVersion: 1,
  mailRequired: true,
  migrated: false,
};
const done = {
  accountKeyVersion: 2,
  mailKeyVersion: 3,
  mailRequired: true,
  migrated: true,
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
let retries: { run: () => void; delay: number }[] = [];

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
  retries = [];
  jest.spyOn(globalThis, "setTimeout").mockImplementation(((
    run: () => void,
    delay?: number,
  ) => {
    retries.push({ run, delay: delay ?? 0 });
    return retries.length;
  }) as typeof setTimeout);
  jest.spyOn(globalThis, "clearTimeout").mockImplementation(() => undefined);
  migrationStatus.mockResolvedValueOnce(pending).mockResolvedValue(done);
  jest.mocked(mailDemoApiService.getAccountStatus).mockResolvedValue({
    email: "owner@solace.test",
    displayName: "Owner",
    provisioned: true,
    mailboxApproved: true,
    fingerprint: "OLD-FINGERPRINT",
  });
  vaultBackup.mockResolvedValue(backupV1);
  unlockVault.mockImplementation(async (encrypted) =>
    encrypted === "sealed-v2" ? vaultV3 : vaultV1,
  );
  rotate.mockResolvedValue({
    email: "owner@solace.test",
    displayName: "Owner",
    stalwartAccountId: "account",
    stalwartPublicKeyId: "key",
    fingerprint: "PQ-FINGERPRINT",
    encryptionAtRestEnabled: true,
  });
});

afterEach(() => {
  mockSession = null;
  notifySessionChange();
  jest.restoreAllMocks();
});

describe("ensureMailKeyUpgraded", () => {
  it("does nothing without an unlocked session", async () => {
    mockSession = null;
    await expect(ensureMailKeyUpgraded()).resolves.toBeNull();
    expect(migrationStatus).not.toHaveBeenCalled();
  });

  it("opens no vault once the account reports its mail key as upgraded", async () => {
    await startSession();
    migrationStatus.mockReset();
    migrationStatus.mockResolvedValue(done);
    await expect(ensureMailKeyUpgraded()).resolves.toBeNull();
    expect(vaultBackup).not.toHaveBeenCalled();
    expect(retries).toEqual([]);
  });

  it("rotates once per session, confirms the activation and tells an open mailbox", async () => {
    await startSession();
    const listener = jest.fn();
    const unsubscribe = subscribeMailKeyUpgrade(listener);
    const [first, second] = await Promise.all([
      ensureMailKeyUpgraded(),
      ensureMailKeyUpgraded(),
    ]);
    unsubscribe();
    expect(first).toBe(second);
    expect(first?.vault.publicKeyFingerprint).toBe("PQ-FINGERPRINT");
    expect(migrationStatus).toHaveBeenCalledTimes(2);
    expect(rotate).toHaveBeenCalledTimes(1);
    expect(rotate.mock.calls[0]?.[0]).toMatchObject({
      vaultVersion: 3,
      fingerprint: "PQ-FINGERPRINT",
      wrapAlgorithm: "e2ee-account-key-v2",
      expectedEncryptedVaultB64: "sealed-v1",
    });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0]?.[0]).toMatchObject({
      passphrase: "new-secret",
      vault: { publicKeyFingerprint: "PQ-FINGERPRINT", vaultVersion: 3 },
    });
    await expect(ensureMailKeyUpgraded()).resolves.toBeNull();
    expect(migrationStatus).toHaveBeenCalledTimes(3);
    expect(retries).toEqual([]);
  });

  it("does not reopen or publish a backup if the account changes during failed-rotation recovery", async () => {
    await startSession();
    const listener = jest.fn();
    const unsubscribe = subscribeMailKeyUpgrade(listener);
    rotate.mockRejectedValueOnce(new Error("Synthetic rejected rotation"));
    vaultBackup.mockReset();
    vaultBackup
      .mockResolvedValueOnce(backupV1)
      .mockImplementationOnce(async () => {
        mockSession = { ...(mockSession as FakeSession), userId: "user-2" };
        return backupV3;
      });
    await expect(ensureMailKeyUpgraded()).resolves.toBeNull();
    expect(unlockVault).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("hands the stored new key to an open mailbox, then resumes the unfinished activation on a bounded retry", async () => {
    await startSession();
    migrationStatus.mockReset();
    migrationStatus
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(pending)
      .mockResolvedValue(done);
    rotate.mockRejectedValueOnce(
      Object.assign(new Error("Mail server unavailable"), { statusCode: 503 }),
    );
    vaultBackup.mockResolvedValueOnce(backupV1).mockResolvedValue(backupV3);
    const listener = jest.fn();
    const unsubscribe = subscribeMailKeyUpgrade(listener);

    await expect(ensureMailKeyUpgraded()).resolves.toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0]?.[0]).toMatchObject({
      vault: { publicKeyFingerprint: "PQ-FINGERPRINT" },
    });
    expect(retries.map((retry) => retry.delay)).toEqual([30_000]);

    retries[0]?.run();
    await expect(ensureMailKeyUpgraded()).resolves.toMatchObject({
      vault: { publicKeyFingerprint: "PQ-FINGERPRINT" },
    });
    unsubscribe();
    expect(rotate).toHaveBeenCalledTimes(2);
    expect(rotate.mock.calls[1]?.[0]).toMatchObject({
      fingerprint: "PQ-FINGERPRINT",
      encryptedVaultB64: "sealed-v2",
      expectedEncryptedVaultB64: "sealed-v2",
    });
    expect(retries).toHaveLength(1);
  });

  it("stops after the opened vault belongs to a session that is no longer active", async () => {
    await startSession();
    const listener = jest.fn();
    const unsubscribe = subscribeMailKeyUpgrade(listener);
    unlockVault.mockImplementationOnce(async () => {
      mockSession = { ...(mockSession as FakeSession), userId: "user-2" };
      return vaultV1;
    });
    await expect(ensureMailKeyUpgraded()).resolves.toBeNull();
    unsubscribe();
    expect(rotate).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
  });

  it("drops the work when the account changes while the vault downloads", async () => {
    await startSession();
    vaultBackup.mockImplementationOnce(async () => {
      mockSession = { ...(mockSession as FakeSession), userId: "user-2" };
      return backupV1;
    });
    await expect(ensureMailKeyUpgraded()).resolves.toBeNull();
    expect(unlockVault).not.toHaveBeenCalled();
    expect(rotate).not.toHaveBeenCalled();
  });

  it("tries again in the same session after a failed attempt", async () => {
    await startSession();
    migrationStatus.mockReset();
    migrationStatus
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(pending)
      .mockResolvedValue(done);
    await expect(ensureMailKeyUpgraded()).resolves.toBeNull();
    await ensureMailKeyUpgraded();
    expect(migrationStatus).toHaveBeenCalledTimes(3);
    expect(rotate).toHaveBeenCalledTimes(1);
  });
});

describe("an inbox still on the classical key", () => {
  it("is told to reread the stored vault when a retry finds another device finished", async () => {
    await startSession();
    migrationStatus.mockReset();
    migrationStatus
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(done);
    const listener = jest.fn();
    const unsubscribe = subscribeMailKeyUpgrade(listener);
    await expect(ensureMailKeyUpgraded()).resolves.toBeNull();
    expect(listener).not.toHaveBeenCalled();

    retries[0]?.run();
    await expect(ensureMailKeyUpgraded()).resolves.toBeNull();
    unsubscribe();
    expect(listener).toHaveBeenCalledWith(null);
    expect(vaultBackup).not.toHaveBeenCalled();
    expect(rotate).not.toHaveBeenCalled();
  });

  it("starts over on a mail sync once the bounded retries ran out", async () => {
    await startSession();
    migrationStatus.mockReset();
    migrationStatus.mockRejectedValue(new Error("offline"));
    await ensureMailKeyUpgraded();
    for (const retry of [0, 1, 2]) {
      retries[retry]?.run();
      await ensureMailKeyUpgraded();
    }
    expect(retries.map((retry) => retry.delay)).toEqual([
      30_000, 120_000, 600_000,
    ]);
    expect(migrationStatus).toHaveBeenCalledTimes(4);

    migrationStatus.mockResolvedValue(done);
    const listener = jest.fn();
    const unsubscribe = subscribeMailKeyUpgrade(listener);
    await recheckMailKeyUpgrade();
    unsubscribe();
    expect(migrationStatus).toHaveBeenCalledTimes(5);
    expect(listener).toHaveBeenCalledWith(null);
  });
});

describe("session reset", () => {
  it("drops a finished upgrade and a pending retry when the session ends", async () => {
    const first = await startSession();
    await expect(ensureMailKeyUpgraded()).resolves.toMatchObject({
      vault: { publicKeyFingerprint: "PQ-FINGERPRINT" },
    });
    mockSession = null;
    notifySessionChange();
    mockSession = first;
    notifySessionChange();
    migrationStatus.mockReset();
    migrationStatus.mockRejectedValue(new Error("offline"));
    await expect(ensureMailKeyUpgraded()).resolves.toBeNull();
    expect(migrationStatus).toHaveBeenCalledTimes(1);
    expect(retries).toHaveLength(1);

    mockSession = null;
    notifySessionChange();
    expect(clearTimeout).toHaveBeenCalledWith(1);
    retries[0]?.run();
    await Promise.resolve();
    expect(migrationStatus).toHaveBeenCalledTimes(1);
  });
});

describe("openNewerUpgradedVault", () => {
  it("opens the stored vault only when it moved past the one a mailbox holds", async () => {
    await startSession();
    vaultBackup.mockResolvedValue(backupV3);
    await expect(
      openNewerUpgradedVault(backupV3, "user-1"),
    ).resolves.toBeNull();
    expect(vaultBackup).not.toHaveBeenCalled();
    await expect(
      openNewerUpgradedVault(backupV1, "user-1"),
    ).resolves.toMatchObject({
      passphrase: "new-secret",
      vault: { publicKeyFingerprint: "PQ-FINGERPRINT" },
    });
    vaultBackup.mockResolvedValue(backupV1);
    await expect(
      openNewerUpgradedVault(backupV1, "user-1"),
    ).resolves.toBeNull();
  });

  it("never reloads another account's mailbox through the active session", async () => {
    await startSession();
    vaultBackup.mockResolvedValue(backupV3);
    await expect(
      openNewerUpgradedVault(backupV1, "user-2"),
    ).resolves.toBeNull();
    expect(vaultBackup).not.toHaveBeenCalled();
    vaultBackup.mockImplementationOnce(async () => {
      mockSession = { ...(mockSession as FakeSession), userId: "user-2" };
      return backupV3;
    });
    await expect(
      openNewerUpgradedVault(backupV1, "user-1"),
    ).resolves.toBeNull();
    expect(unlockVault).not.toHaveBeenCalled();
  });
});

describe("openMailVaultBackup", () => {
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
