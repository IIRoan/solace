import {
  activateSessionData,
  closeSessionData,
} from "@workspace/native-core/lib/session-data-lifecycle";
import { subscribeMailKeyMigration } from "@workspace/native-core/lib/account-mail-migration";
/**
 * Tests for mail-crypto.ts
 *
 * We mock:
 *  - native-vault-crypto (to avoid running a full argon2id derivation)
 *  - mail-password-cache (to control stored password)
 *  - the shared mail API service (vault backup reads and writes)
 *  - openpgp (heavy PGP lib)
 *
 * This lets the tests run fast and focus on the orchestration logic:
 * candidate ordering, cache behaviour, error propagation, and logging.
 */

import { buildOutgoingMimeMessage, resolveMailServerPolicy, MAX_PGP_DECRYPT_BYTES } from "@workspace/calendar-core";
import {
  ensureVaultLoaded,
  decryptMailMessage,
  decryptPgpMimeMessage,
  clearVaultCache,
  holdVaultUnlock,
  releaseVaultUnlock,
  isVaultLoaded,
  getLoadedVaultFingerprint,
  type MailDecryptResult,
} from "./mail-crypto";
import type { MailRuntime } from "./mail-runtime";

// ─── Mocks ────────────────────────────────────────────────────────────────────

jest.mock("@workspace/logger", () => ({
  createLogger: () => ({
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
  }),
}));

jest.mock("@workspace/native-core/lib/account-mail-migration", () => ({
  subscribeMailKeyMigration: jest.fn(),
}));
jest.mock("@workspace/native-core/lib/e2ee-session", () => ({
  getActiveE2eeSession: () => ({ userId: "u1" }),
}));
const onMigration = jest.mocked(subscribeMailKeyMigration).mock.calls[0]?.[0];

const mockGetVaultBackup = jest.fn();
const mockUpsertAccountVaultBackup = jest.fn();
jest.mock("@workspace/native-core/lib/api", () => ({
  mailApiService: {
    getAccountVaultBackup: (...args: unknown[]) => mockGetVaultBackup(...args),
    upsertAccountVaultBackup: (...args: unknown[]) =>
      mockUpsertAccountVaultBackup(...args),
  },
}));

jest.mock("@workspace/native-core/lib/constants", () => ({
  API_BASE_URL: "https://api.example.com",
  SECURE_STORE_KEYS: {
    MAIL_VAULT_PASSWORD: "MAIL_VAULT_PASSWORD",
    MAIL_VAULT_DERIVED_KEY: "MAIL_VAULT_DERIVED_KEY",
  },
}));

// Mock vault crypto with a fast in-memory implementation
const mockUnlockVault = jest.fn();
const mockCreateEncryptedMailVault = jest.fn();
const mockWrapVaultSecret = jest.fn(
  async (secret: string): Promise<string | null> => `wrapped:${secret}`,
);
const mockUnwrapVaultSecret = jest.fn(
  async (wrapped: string): Promise<string | null> =>
    wrapped.replace(/^wrapped:/, ""),
);

jest.mock("./vault-secret", () => ({
  generateVaultSecret: () => "sealed-secret",
  wrapVaultSecret: (secret: string) => mockWrapVaultSecret(secret),
  unwrapVaultSecret: (wrapped: string) => mockUnwrapVaultSecret(wrapped),
}));

jest.mock("./native-vault-crypto", () => {
  const actual = jest.requireActual("./native-vault-crypto") as typeof import("./native-vault-crypto");
  return {
    ...actual,
    unlockEncryptedMailVault: (...args: unknown[]) => mockUnlockVault(...args),
    createEncryptedMailVault: (...args: unknown[]) =>
      mockCreateEncryptedMailVault(...args),
  };
});

// Control the cached private key
const mockLoadCachedPrivateKey = jest.fn<Promise<string | null>, []>();
const mockSaveCachedPrivateKey = jest.fn();
jest.mock("./mail-password-cache", () => ({
  clearMailVaultPassword: jest.fn(),
  clearDerivedVaultKey: jest.fn(),
  loadCachedPrivateKey: () => mockLoadCachedPrivateKey(),
  saveCachedPrivateKey: (...args: unknown[]) => mockSaveCachedPrivateKey(...args),
  clearCachedPrivateKey: jest.fn(),
}));

// Stub openpgp so tests are fast and deterministic
const mockReadMessage = jest.fn();
const mockReadPrivateKey = jest.fn();
const mockDecryptKey = jest.fn();
const mockEncryptKey = jest.fn();
const mockDecrypt = jest.fn();
const mockReadKey = jest.fn();
jest.mock("openpgp", () => ({
  readMessage: (...args: unknown[]) => mockReadMessage(...args),
  readPrivateKey: (...args: unknown[]) => mockReadPrivateKey(...args),
  decryptKey: (...args: unknown[]) => mockDecryptKey(...args),
  encryptKey: (...args: unknown[]) => mockEncryptKey(...args),
  decrypt: (...args: unknown[]) => mockDecrypt(...args),
  readKey: (...args: unknown[]) => mockReadKey(...args),
}));

// Stub the shared MIME parser
const mockParseMimeBody = jest.fn();
jest.mock("@workspace/calendar-core/mail-mime-parser", () => ({
  ...jest.requireActual("@workspace/calendar-core/mail-mime-parser"),
  parseMailMimeContent: (...args: unknown[]) => mockParseMimeBody(...args),
}));

// Allow overriding extractPgpMimeCiphertextBlobId per test
const mockExtractBlobId = jest.fn<string | null, [unknown]>();
jest.mock("./message-security", () => ({
  ...jest.requireActual("./message-security"),
  extractPgpMimeCiphertextBlobId: (arg: unknown) => mockExtractBlobId(arg),
}));

// ─── Helpers ──────────────────────────────────────────────────────────────────

const MOCK_VAULT_BACKUP = {
  email: "alice@example.com",
  vaultVersion: 1,
  encryptedVaultB64: "base64encodedvault==",
  kdf: "argon2id",
  kdfParams: {
    saltB64: "abc123==",
    memoryKiB: 65536,
    iterations: 3,
    parallelism: 4,
  },
};

const MOCK_SAFE_VAULT_BACKUP = {
  ...MOCK_VAULT_BACKUP,
  kdfParams: {
    saltB64: "safe123==",
    memoryKiB: 8192,
    iterations: 1,
    parallelism: 1,
  },
};

const MOCK_VAULT = {
  userId: "user-1",
  email: "alice@example.com",
  publicKeyArmored: "-----BEGIN PGP PUBLIC KEY BLOCK-----",
  publicKeyFingerprint: "AABBCCDDEE",
  encryptedPrivateKeyArmored: "-----BEGIN PGP PRIVATE KEY BLOCK-----",
  kdf: "argon2id",
  kdfParams: MOCK_VAULT_BACKUP.kdfParams,
  vaultVersion: 1,
  createdAt: "2025-01-01T00:00:00.000Z",
};

const MOCK_PRIVATE_KEY = {
  isDecrypted: () => false,
} as any;

const MOCK_DECRYPTED_KEY = {
  isDecrypted: () => true,
  armor: () => "-----BEGIN PGP PRIVATE KEY BLOCK-----\nDecryptedKey\n-----END PGP PRIVATE KEY BLOCK-----",
  getFingerprint: () => MOCK_VAULT.publicKeyFingerprint.toLowerCase(),
} as any;


const mockGetBlobAsText = jest.fn();

function buildRuntime(overrides?: Partial<MailRuntime["config"]>): MailRuntime {
  return {
    config: {
      defaultDomain: "example.com",
      discoveryBaseUrl: "https://mail.example.com",
      signupEnabled: true,
      oauth: {} as any,
      ...overrides,
    },
    client: {
      getBlobAsText: (...args: unknown[]) => mockGetBlobAsText(...args),
    } as any,
    session: {} as any,
    accountId: "account-1",
    mailboxes: [],
    identities: [],
    pickerIdentities: [],
    encryptedAtRest: false,
    mailServerPolicy: resolveMailServerPolicy({}),
  };
}

function mockSuccessfulVaultLoad(vaultVersion = 1) {
  // Backend: a vault sealed to the owner's account key.
  mockGetVaultBackup.mockResolvedValueOnce({
    ...MOCK_VAULT_BACKUP,
    vaultVersion,
    wrappedSecret: "wrapped:sealed-secret",
    wrapAlgorithm: "e2ee-account-key-v1",
  });
  mockUnlockVault.mockResolvedValueOnce(MOCK_VAULT);
  // PGP private key
  mockReadPrivateKey.mockResolvedValueOnce(MOCK_PRIVATE_KEY);
  mockDecryptKey.mockResolvedValueOnce(MOCK_DECRYPTED_KEY);
}

// ─── Tests ────────────────────────────────────────────────────────────────────

/** Pre-handled so an unconsumed fixture can never surface as an unhandled rejection. */
function rejectedSignature(message: string): Promise<boolean> {
  const rejected = Promise.reject(new Error(message));
  rejected.catch(() => undefined);
  return rejected;
}

describe("mail-crypto", () => {
  beforeEach(() => {
    activateSessionData("u1");
    clearVaultCache();
    // resetAllMocks clears mock implementations AND the once-queue
    jest.resetAllMocks();
    mockWrapVaultSecret.mockImplementation(
      async (secret) => `wrapped:${secret}`,
    );
    mockUnwrapVaultSecret.mockImplementation(async (wrapped) =>
      wrapped.replace(/^wrapped:/, ""),
    );
    mockLoadCachedPrivateKey.mockResolvedValue(null);
    mockSaveCachedPrivateKey.mockResolvedValue(undefined);
    mockUpsertAccountVaultBackup.mockResolvedValue(undefined);
    mockCreateEncryptedMailVault.mockResolvedValue({
      encryptedVaultB64: "migrated-vault-b64",
      kdf: "argon2id",
      kdfParams: {
        saltB64: "migrated-salt",
        memoryKiB: 8192,
        iterations: 1,
        parallelism: 1,
      },
    });
    mockEncryptKey.mockResolvedValue({
      armor: () => "-----BEGIN PGP PRIVATE KEY BLOCK-----\nReEncrypted\n-----END PGP PRIVATE KEY BLOCK-----",
    });
    mockExtractBlobId.mockReturnValue(null);
    mockParseMimeBody.mockReturnValue({ text: null, html: null, attachments: [], truncated: false });
  });

  // ── ensureVaultLoaded ──────────────────────────────────────────────────────

  describe("ensureVaultLoaded", () => {
    it("reopens the activated vault when background migration finishes during an older load", async () => {
      let finish: (vault: typeof MOCK_VAULT) => void = () => undefined;
      let entered: () => void = () => undefined;
      const loading = new Promise<void>((resolve) => { entered = resolve; });
      mockSuccessfulVaultLoad();
      mockUnlockVault.mockReset().mockImplementationOnce(() => {
        entered();
        return new Promise<typeof MOCK_VAULT>((resolve) => { finish = resolve; });
      });
      const runtime = buildRuntime();
      const pending = ensureVaultLoaded(runtime);
      await loading;
      if (!onMigration) throw new Error("Migration listener was not registered.");
      onMigration("u1");
      mockSuccessfulVaultLoad(2);
      const upgraded = { ...MOCK_VAULT, vaultVersion: 2, publicKeyFingerprint: "1122334455" };
      mockUnlockVault.mockReset().mockResolvedValueOnce(upgraded);
      finish(MOCK_VAULT);

      const opened = await pending;
      expect(opened.vault.publicKeyFingerprint).toBe(upgraded.publicKeyFingerprint);
      expect(await ensureVaultLoaded(runtime)).toBe(opened);
      expect(mockGetVaultBackup).toHaveBeenCalledTimes(2);
    });

    it("keeps a current vault when the launch's migration check finds nothing to do", async () => {
      mockSuccessfulVaultLoad(3);
      mockUnlockVault.mockReset().mockResolvedValueOnce({ ...MOCK_VAULT, vaultVersion: 3 });
      const runtime = buildRuntime();
      const opened = await ensureVaultLoaded(runtime);
      if (!onMigration) throw new Error("Migration listener was not registered.");
      onMigration("u1");

      expect(await ensureVaultLoaded(runtime)).toBe(opened);
      expect(mockGetVaultBackup).toHaveBeenCalledTimes(1);
    });

    it("opens a sealed vault with the unwrapped secret", async () => {
      mockSuccessfulVaultLoad();

      const runtime = buildRuntime();
      await ensureVaultLoaded(runtime);

      expect(mockUnwrapVaultSecret).toHaveBeenCalledWith(
        "wrapped:sealed-secret",
      );
      expect(mockUnlockVault).toHaveBeenCalledWith(
        MOCK_VAULT_BACKUP.encryptedVaultB64,
        "sealed-secret",
        MOCK_VAULT_BACKUP.kdfParams,
      );
      // Only the vault backup is fetched; no server key material exists.
      expect(mockGetVaultBackup).toHaveBeenCalledTimes(1);
    });

    it("refuses a vault without the account-key seal", async () => {
      mockGetVaultBackup.mockResolvedValueOnce(MOCK_VAULT_BACKUP);

      const runtime = buildRuntime();
      await expect(ensureVaultLoaded(runtime)).rejects.toThrow(
        "not sealed to your encryption key",
      );
      expect(mockUnlockVault).not.toHaveBeenCalled();
    });

    it("refuses when the secret cannot be unsealed on this device", async () => {
      mockGetVaultBackup.mockResolvedValueOnce({
        ...MOCK_VAULT_BACKUP,
        wrappedSecret: "wrapped:sealed-secret",
      });
      mockUnwrapVaultSecret.mockResolvedValueOnce(null);

      const runtime = buildRuntime();
      await expect(ensureVaultLoaded(runtime)).rejects.toThrow(
        "could not be unlocked",
      );
      expect(mockUnlockVault).not.toHaveBeenCalled();
    });

    it("skips S2K when a valid decrypted private key is found in SecureStore cache", async () => {
      mockSuccessfulVaultLoad();
      mockLoadCachedPrivateKey.mockResolvedValueOnce(
        MOCK_DECRYPTED_KEY.armor(),
      );
      mockReadPrivateKey.mockResolvedValueOnce(MOCK_DECRYPTED_KEY);

      const runtime = buildRuntime();
      await ensureVaultLoaded(runtime);

      expect(mockDecryptKey).not.toHaveBeenCalled();
    });

    it("throws when vault backup is unavailable", async () => {
      mockGetVaultBackup.mockRejectedValueOnce({
        error: "Not Found",
        message: "Mail vault backup not found",
        statusCode: 404,
      });

      const runtime = buildRuntime();
      await expect(ensureVaultLoaded(runtime)).rejects.toThrow(/vault backup/i);
    });

    it("waits for a held unlock instead of failing before the E2EE session exists", async () => {
      mockSuccessfulVaultLoad();
      holdVaultUnlock();

      const pending = ensureVaultLoaded(buildRuntime());
      await Promise.resolve();
      expect(mockGetVaultBackup).not.toHaveBeenCalled();

      releaseVaultUnlock();
      await pending;
      expect(mockGetVaultBackup).toHaveBeenCalledTimes(1);
    });

    it("rejects a vault unlock completed after close and same-account sign-in", async () => {
      const runtime = buildRuntime();
      mockGetVaultBackup.mockResolvedValueOnce({ ...MOCK_VAULT_BACKUP, wrappedSecret: "wrapped:sealed-secret", wrapAlgorithm: "e2ee-account-key-v1" });
      mockReadPrivateKey.mockResolvedValueOnce(MOCK_PRIVATE_KEY);
      mockDecryptKey.mockResolvedValueOnce(MOCK_DECRYPTED_KEY);
      let enter = () => undefined as void;
      const entered = new Promise<void>((resolve) => {
        enter = resolve;
      });
      let finish = () => undefined as void;
      const original = mockUnlockVault.getMockImplementation();
      mockUnlockVault.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            enter();
            finish = () => resolve(MOCK_VAULT);
          }),
      );
      const loading = ensureVaultLoaded(runtime);
      const result = expect(loading).rejects.toThrow("session ended");
      await entered;
      await closeSessionData();
      activateSessionData("u1");
      finish();
      await result;
      expect(isVaultLoaded()).toBe(false);
      mockUnlockVault.mockImplementation(original);
    });

    it("sign-out releases a held unlock so waiters settle", async () => {
      mockGetVaultBackup.mockRejectedValueOnce({
        error: "Unauthorized",
        message: "Authentication required",
        statusCode: 401,
      });
      holdVaultUnlock();

      const pending = ensureVaultLoaded(buildRuntime());
      clearVaultCache();

      await expect(pending).rejects.toThrow(/session ended/i);
    });

    it("returns the cached vault on repeated calls (does not re-fetch)", async () => {
      mockSuccessfulVaultLoad();
      const runtime = buildRuntime();

      const v1 = await ensureVaultLoaded(runtime);
      const v2 = await ensureVaultLoaded(runtime);

      expect(v1).toBe(v2);
      // Only the vault backup is fetched; no server key material exists.
      expect(mockGetVaultBackup).toHaveBeenCalledTimes(1);
    });

    it("opens a sealed vault without asking the server for key material", async () => {
      mockGetVaultBackup.mockResolvedValueOnce({
        ...MOCK_SAFE_VAULT_BACKUP,
        wrappedSecret: "wrapped:sealed-secret",
        wrapAlgorithm: "e2ee-account-key-v1",
      });
      mockUnlockVault.mockResolvedValueOnce(MOCK_VAULT);
      mockReadPrivateKey.mockResolvedValueOnce(MOCK_PRIVATE_KEY);
      mockDecryptKey.mockResolvedValueOnce(MOCK_DECRYPTED_KEY);

      const runtime = buildRuntime();
      await ensureVaultLoaded(runtime);

      expect(mockUnwrapVaultSecret).toHaveBeenCalledWith(
        "wrapped:sealed-secret",
      );
      expect(mockUnlockVault).toHaveBeenCalledWith(
        MOCK_SAFE_VAULT_BACKUP.encryptedVaultB64,
        "sealed-secret",
        MOCK_SAFE_VAULT_BACKUP.kdfParams,
      );
      // Only the vault backup was fetched — no key-material request at all.
      expect(mockGetVaultBackup).toHaveBeenCalledTimes(1);
      expect(mockUpsertAccountVaultBackup).not.toHaveBeenCalled();
    });
  });

  // ─── decryptMailMessage ────────────────────────────────────────────────────

  describe("decryptMailMessage", () => {
    beforeEach(() => {
      activateSessionData("u1");
      mockSuccessfulVaultLoad();
    });

    it("decrypts a PGP message successfully", async () => {
      const mockMessage = {};
      mockReadMessage.mockResolvedValueOnce(mockMessage);
      mockDecrypt.mockResolvedValueOnce({
        data: "Decrypted content",
        signatures: [],
      });

      const runtime = buildRuntime();
      const result: MailDecryptResult = await decryptMailMessage(
        runtime,
        "msg-001",
        "-----BEGIN PGP MESSAGE-----\n...",
      );

      expect(result.plaintext).toBe("Decrypted content");
      expect(result.signatureVerificationState).toBe("not_signed");
      expect(result.hasVerifiedSignature).toBe(false);
    });

    it("extracts html from decrypted inline MIME payloads", async () => {
      const mime = buildOutgoingMimeMessage({
        text: "Hello world",
        html: "<p>Hello <strong>world</strong></p>",
      });
      mockReadMessage.mockResolvedValueOnce({});
      mockDecrypt.mockResolvedValueOnce({
        data: mime,
        signatures: [],
      });
      mockParseMimeBody.mockImplementationOnce(
        jest.requireActual("@workspace/calendar-core/mail-mime-parser").parseMailMimeContent,
      );

      const runtime = buildRuntime();
      const result = await decryptMailMessage(
        runtime,
        "msg-inline-html",
        "-----BEGIN PGP MESSAGE-----",
      );

      expect(result.plaintext).toBe("Hello world");
      expect(result.html).toBe("<p>Hello <strong>world</strong></p>");
    });

    it("marks an inline HTML-only MIME fallback as unsuitable for draft editing", async () => {
      const mime = "Content-Type: text/html\r\n\r\n<p>HTML only</p>";
      mockReadMessage.mockResolvedValueOnce({});
      mockDecrypt.mockResolvedValueOnce({ data: mime, signatures: [] });
      mockParseMimeBody.mockImplementationOnce(jest.requireActual("@workspace/calendar-core/mail-mime-parser").parseMailMimeContent);
      const result = await decryptMailMessage(buildRuntime(), "inline-html-only", "-----BEGIN PGP MESSAGE-----");
      expect(result.plaintext).toBe(mime);
      expect(result.html).toBe("<p>HTML only</p>");
      expect(result.rawMimeFallback).toBe(true);
    });

    it("reports unverified signature when no sender key is provided", async () => {
      mockReadMessage.mockResolvedValueOnce({});
      mockDecrypt.mockResolvedValueOnce({
        data: "Hello",
        signatures: [{ verified: Promise.resolve(true) }],
      });

      const runtime = buildRuntime();
      const result = await decryptMailMessage(
        runtime,
        "msg-002",
        "-----BEGIN PGP MESSAGE-----",
      );
      expect(result.signatureVerificationState).toBe("unverified");
    });

    it("reports verified signature when sender key is provided and verification passes", async () => {
      const senderKey = { getFingerprint: () => "other-sender" };
      mockReadMessage.mockResolvedValueOnce({});
      mockReadKey.mockResolvedValueOnce(senderKey);
      mockDecrypt.mockResolvedValueOnce({
        data: "Signed content",
        signatures: [{ verified: Promise.resolve(true) }],
      });

      const runtime = buildRuntime();
      const result = await decryptMailMessage(
        runtime,
        "msg-003",
        "-----BEGIN PGP MESSAGE-----",
        "-----BEGIN PGP PUBLIC KEY BLOCK-----",
      );
      expect(result.signatureVerificationState).toBe("verified");
      expect(result.hasVerifiedSignature).toBe(true);
    });

    it("reports failed signature when verification throws", async () => {
      const senderKey = { getFingerprint: () => "other-sender" };
      mockReadMessage.mockResolvedValueOnce({});
      mockReadKey.mockResolvedValueOnce(senderKey);
      mockDecrypt.mockResolvedValueOnce({
        data: "Bad sig",
        signatures: [{ verified: rejectedSignature("sig invalid") }],
      });

      const runtime = buildRuntime();
      const result = await decryptMailMessage(
        runtime,
        "msg-004",
        "-----BEGIN PGP MESSAGE-----",
        "-----BEGIN PGP PUBLIC KEY BLOCK-----",
      );
      expect(result.signatureVerificationState).toBe("failed");
    });

    it("verifies signatures on intermediate PGP layers before peeling further", async () => {
      const nestedInner = [
        "-----BEGIN PGP MESSAGE-----",
        "inner-ciphertext",
        "-----END PGP MESSAGE-----",
      ].join("\n");
      const senderKey = { getFingerprint: () => "other-sender" };

      mockReadMessage
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({});
      mockReadKey.mockResolvedValueOnce(senderKey);
      mockDecrypt
        .mockResolvedValueOnce({
          data: nestedInner,
          signatures: [{ verified: Promise.resolve(true) }],
        })
        .mockResolvedValueOnce({
          data: "Final plaintext",
          signatures: [],
        });

      const runtime = buildRuntime();
      const result = await decryptMailMessage(
        runtime,
        "msg-nested-sig",
        "-----BEGIN PGP MESSAGE-----",
        "-----BEGIN PGP PUBLIC KEY BLOCK-----",
      );

      expect(mockDecrypt).toHaveBeenCalledTimes(2);
      expect(result.plaintext).toBe("Final plaintext");
      expect(result.signatureVerificationState).toBe("verified");
      expect(result.hasVerifiedSignature).toBe(true);
    });

    it("handles Uint8Array data from openpgp.decrypt", async () => {
      const encoder = new TextEncoder();
      mockReadMessage.mockResolvedValueOnce({});
      mockDecrypt.mockResolvedValueOnce({
        data: encoder.encode("Binary content"),
        signatures: [],
      });

      const runtime = buildRuntime();
      const result = await decryptMailMessage(
        runtime,
        "msg-005",
        "-----BEGIN PGP MESSAGE-----",
      );
      expect(result.plaintext).toBe("Binary content");
    });

    it("throws and propagates errors from ensureVaultLoaded", async () => {
      // Override beforeEach setup — test a failure path
      jest.resetAllMocks();
      mockWrapVaultSecret.mockImplementation(
        async (secret) => `wrapped:${secret}`,
      );
      mockUnwrapVaultSecret.mockImplementation(async (wrapped) =>
        wrapped.replace(/^wrapped:/, ""),
      );

      mockGetVaultBackup.mockRejectedValueOnce({
        error: "Service Unavailable",
        message: "Service unavailable",
        statusCode: 503,
      });

      const runtime = buildRuntime();
      await expect(
        decryptMailMessage(runtime, "msg-006", "-----BEGIN PGP MESSAGE-----"),
      ).rejects.toThrow(/vault backup/i);
    });
  });

  // ── isVaultLoaded / getLoadedVaultFingerprint ──────────────────────────────

  describe("isVaultLoaded / getLoadedVaultFingerprint", () => {
    it("returns false and null before loading", () => {
      expect(isVaultLoaded()).toBe(false);
      expect(getLoadedVaultFingerprint()).toBeNull();
    });

    it("returns true and the fingerprint after loading", async () => {
      mockSuccessfulVaultLoad();
      const runtime = buildRuntime();
      await ensureVaultLoaded(runtime);

      expect(isVaultLoaded()).toBe(true);
      expect(getLoadedVaultFingerprint()).toBe(MOCK_VAULT.publicKeyFingerprint);
    });

    it("returns false and null after clearVaultCache", async () => {
      mockSuccessfulVaultLoad();
      const runtime = buildRuntime();
      await ensureVaultLoaded(runtime);

      clearVaultCache();
      expect(isVaultLoaded()).toBe(false);
      expect(getLoadedVaultFingerprint()).toBeNull();
    });
  });

  // ── decryptPgpMimeMessage ──────────────────────────────────────────────────

  describe("decryptPgpMimeMessage", () => {
    beforeEach(() => {
      activateSessionData("u1");
      mockSuccessfulVaultLoad();
    });

    const MOCK_BODY_STRUCTURE = {
      type: "multipart/encrypted",
      subParts: [
        { type: "application/pgp-encrypted" },
        { type: "application/octet-stream", blobId: "blob-abc-123" },
      ],
    };

    it("fetches blob, decrypts PGP, and parses MIME", async () => {
      const armoredCiphertext = "-----BEGIN PGP MESSAGE-----\nFakeData\n-----END PGP MESSAGE-----";
      mockExtractBlobId.mockReturnValue("blob-abc-123");
      mockGetBlobAsText.mockResolvedValueOnce(armoredCiphertext);
      mockReadMessage.mockResolvedValueOnce({});
      mockDecrypt.mockResolvedValueOnce({ data: "Content-Type: text/plain\r\n\r\nHello MIME world", signatures: [] });
      mockParseMimeBody.mockReturnValueOnce({
        text: "Hello MIME world",
        html: null,
        attachments: [],
      });

      const runtime = buildRuntime();
      const result = await decryptPgpMimeMessage(runtime, "msg-mime-001", MOCK_BODY_STRUCTURE as any);

      expect(mockExtractBlobId).toHaveBeenCalledWith(MOCK_BODY_STRUCTURE);
      expect(mockGetBlobAsText).toHaveBeenCalled();
      expect(mockReadMessage).toHaveBeenCalledWith({ armoredMessage: armoredCiphertext, config: { maxDecompressedMessageSize: MAX_PGP_DECRYPT_BYTES } });
      expect(mockParseMimeBody).toHaveBeenCalled();
      expect(result.plaintext).toBe("Hello MIME world");
      expect(result.html).toBeNull();
      expect(result.attachments).toEqual([]);
      expect(result.signatureVerificationState).toBe("not_signed");
    });

    it("returns HTML when MIME parser finds an HTML body", async () => {
      mockExtractBlobId.mockReturnValue("blob-xyz");
      mockGetBlobAsText.mockResolvedValueOnce("-----BEGIN PGP MESSAGE-----");
      mockReadMessage.mockResolvedValueOnce({});
      mockDecrypt.mockResolvedValueOnce({ data: "mime-payload", signatures: [] });
      mockParseMimeBody.mockReturnValueOnce({
        text: "plain text",
        html: "<p>HTML content</p>",
        attachments: [],
      });

      const runtime = buildRuntime();
      const result = await decryptPgpMimeMessage(runtime, "msg-mime-002", MOCK_BODY_STRUCTURE as any);

      expect(result.plaintext).toBe("plain text");
      expect(result.html).toBe("<p>HTML content</p>");
    });

    it("marks structured HTML-only MIME without a text part as a raw fallback", async () => {
      const mime = "Content-Type: text/html\r\n\r\n<p>HTML only</p>";
      mockExtractBlobId.mockReturnValue("blob-html-only");
      mockGetBlobAsText.mockResolvedValueOnce("-----BEGIN PGP MESSAGE-----");
      mockReadMessage.mockResolvedValueOnce({});
      mockDecrypt.mockResolvedValueOnce({ data: mime, signatures: [] });
      mockParseMimeBody.mockImplementationOnce(jest.requireActual("@workspace/calendar-core/mail-mime-parser").parseMailMimeContent);
      const result = await decryptPgpMimeMessage(buildRuntime(), "structured-html-only", MOCK_BODY_STRUCTURE);
      expect(result.plaintext).toBe(mime);
      expect(result.rawMimeFallback).toBe(true);
    });

    it("falls back to raw plaintext when MIME parser throws", async () => {
      mockExtractBlobId.mockReturnValue("blob-xyz");
      mockGetBlobAsText.mockResolvedValueOnce("-----BEGIN PGP MESSAGE-----");
      mockReadMessage.mockResolvedValueOnce({});
      mockDecrypt.mockResolvedValueOnce({ data: "raw decrypted content", signatures: [] });
      mockParseMimeBody.mockImplementationOnce(() => { throw new Error("MIME parse error"); });

      const runtime = buildRuntime();
      const result = await decryptPgpMimeMessage(runtime, "msg-mime-003", MOCK_BODY_STRUCTURE as any);

      expect(result.plaintext).toBe("raw decrypted content");
      expect(result.rawMimeFallback).toBe(true);
      expect(result.attachments).toEqual([]);
    });

    it("refuses oversized MIME instead of rendering raw content", async () => {
      mockExtractBlobId.mockReturnValue("blob-xyz");
      mockGetBlobAsText.mockResolvedValueOnce("-----BEGIN PGP MESSAGE-----");
      mockReadMessage.mockResolvedValueOnce({});
      mockDecrypt.mockResolvedValueOnce({ data: "bounded decrypted content", signatures: [] });
      mockParseMimeBody.mockImplementationOnce(() => { throw new Error("This message has too many lines to open here."); });

      await expect(decryptPgpMimeMessage(buildRuntime(), "msg-limit", MOCK_BODY_STRUCTURE)).rejects.toThrow("too many lines to open");
    });

    it("throws when ciphertext blobId cannot be located", async () => {
      mockExtractBlobId.mockReturnValue(null);

      const runtime = buildRuntime();
      await expect(
        decryptPgpMimeMessage(runtime, "msg-mime-004", MOCK_BODY_STRUCTURE as any),
      ).rejects.toThrow(/ciphertext blob/i);
    });

    it("throws when blob fetch fails", async () => {
      mockExtractBlobId.mockReturnValue("blob-xyz");
      mockGetBlobAsText.mockRejectedValueOnce(new Error("Network timeout"));

      const runtime = buildRuntime();
      await expect(
        decryptPgpMimeMessage(runtime, "msg-mime-005", MOCK_BODY_STRUCTURE as any),
      ).rejects.toThrow(/Network timeout/);
    });
  });
});
