import {
  activateSessionData,
  closeSessionData,
} from "@workspace/native-core/lib/session-data-lifecycle";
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

import { buildOutgoingMimeMessage, JmapHttpStatusError, resolveMailServerPolicy, MAX_PGP_DECRYPT_BYTES } from "@workspace/calendar-core";
import {
  ensureVaultLoaded,
  decryptMailMessage,
  decryptPgpMimeMessage,
  clearVaultCache,
  isVaultLoaded,
  isMailVaultCurrent,
  getVaultLabels,
  saveVaultLabels,
  type MailDecryptResult,
} from "./mail-crypto";
import { holdVaultUnlock, releaseVaultUnlock } from "./vault-unlock-gate";
import type { MailRuntime } from "./mail-runtime";
import { resolveDisplayAttachments } from "./message-security";

// ─── Mocks ────────────────────────────────────────────────────────────────────

const mockLogWarn = jest.fn();
jest.mock("@workspace/logger", () => ({
  createLogger: () => ({
    debug: jest.fn(),
    warn: (...args: unknown[]) => mockLogWarn(...args),
    error: jest.fn(),
    info: jest.fn(),
  }),
}));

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
const mockUnwrapVaultSecret = jest.fn(
  async (wrapped: string): Promise<string | null> =>
    wrapped.replace(/^wrapped:/, ""),
);

jest.mock("./vault-secret", () => ({
  unwrapVaultSecret: (wrapped: string) => mockUnwrapVaultSecret(wrapped),
}));

jest.mock("./native-vault-crypto", () => {
  const actual = jest.requireActual("./native-vault-crypto") as typeof import("./native-vault-crypto");
  return {
    ...actual,
    unlockEncryptedMailVault: (...args: unknown[]) => mockUnlockVault(...args),
    createEncryptedMailVault: async () => ({ encryptedVaultB64: "resealed==", kdf: "argon2id", kdfParams: MOCK_VAULT_BACKUP.kdfParams }),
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
const mockDecrypt = jest.fn();
const mockReadKey = jest.fn();
jest.mock("openpgp", () => ({
  readMessage: (...args: unknown[]) => mockReadMessage(...args),
  readPrivateKey: (...args: unknown[]) => mockReadPrivateKey(...args),
  decryptKey: (...args: unknown[]) => mockDecryptKey(...args),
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
    wrapAlgorithm: vaultVersion === 1 ? "e2ee-account-key-v1" : "e2ee-account-key-v2",
  });
  mockUnlockVault.mockResolvedValueOnce({ ...MOCK_VAULT, vaultVersion });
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
    mockUnwrapVaultSecret.mockImplementation(async (wrapped) =>
      wrapped.replace(/^wrapped:/, ""),
    );
    mockLoadCachedPrivateKey.mockResolvedValue(null);
    mockSaveCachedPrivateKey.mockResolvedValue(undefined);
    mockExtractBlobId.mockReturnValue(null);
    mockParseMimeBody.mockReturnValue({ text: null, html: null, attachments: [], truncated: false });
  });

  // ── ensureVaultLoaded ──────────────────────────────────────────────────────

  describe("ensureVaultLoaded", () => {

    it("shares the current vault between a waiting reader and warm-start session setup", async () => {
      mockSuccessfulVaultLoad(3);
      holdVaultUnlock();
      const reader = ensureVaultLoaded();
      releaseVaultUnlock();
      const opened = await ensureVaultLoaded();

      expect(await reader).toBe(opened);
      expect(isMailVaultCurrent(opened)).toBe(true);
      expect(mockGetVaultBackup).toHaveBeenCalledTimes(1);
      expect(mockUnlockVault).toHaveBeenCalledTimes(1);
    });

    it("opens a sealed vault with the unwrapped secret", async () => {
      mockSuccessfulVaultLoad();

      await ensureVaultLoaded();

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

      await expect(ensureVaultLoaded()).rejects.toThrow(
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

      await expect(ensureVaultLoaded()).rejects.toThrow(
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

      await ensureVaultLoaded();

      expect(mockDecryptKey).not.toHaveBeenCalled();
    });

    it("throws when vault backup is unavailable", async () => {
      mockGetVaultBackup.mockRejectedValueOnce({
        error: "Not Found",
        message: "Mail vault backup not found",
        statusCode: 404,
      });

      await expect(ensureVaultLoaded()).rejects.toThrow(/vault backup/i);
    });

    it("waits for a held unlock instead of failing before the E2EE session exists", async () => {
      mockSuccessfulVaultLoad();
      holdVaultUnlock();

      const pending = ensureVaultLoaded();
      await Promise.resolve();
      expect(mockGetVaultBackup).not.toHaveBeenCalled();

      releaseVaultUnlock();
      await pending;
      expect(mockGetVaultBackup).toHaveBeenCalledTimes(1);
    });

    it("rejects a vault unlock completed after close and same-account sign-in", async () => {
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
      const loading = ensureVaultLoaded();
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

      const pending = ensureVaultLoaded();
      clearVaultCache();

      await expect(pending).rejects.toThrow(/session ended/i);
    });

    it("returns the cached vault on repeated calls (does not re-fetch)", async () => {
      mockSuccessfulVaultLoad();

      const v1 = await ensureVaultLoaded();
      const v2 = await ensureVaultLoaded();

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

      await ensureVaultLoaded();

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

      const result: MailDecryptResult = await decryptMailMessage(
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

      const result = await decryptMailMessage(
        "msg-inline-html",
        "-----BEGIN PGP MESSAGE-----",
      );

      expect(result.plaintext).toBe("Hello world");
      expect(result.html).toBe("<p>Hello <strong>world</strong></p>");
    });

    it("lists the files the HTML does not already show in place", async () => {
      const picture = (cid: string) =>
        `--r\r\nContent-Type: image/png; name=${cid}.png\r\nContent-Disposition: inline\r\nContent-ID: <${cid}>\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0KGgo=\r\n`;
      const mime =
        'Content-Type: multipart/related; boundary="r"\r\n\r\n--r\r\nContent-Type: text/html\r\n\r\n<img src="cid:shown">\r\n' +
        `${picture("shown")}${picture("unplaced")}--r--\r\n`;
      mockReadMessage.mockResolvedValueOnce({});
      mockDecrypt.mockResolvedValueOnce({ data: mime, signatures: [] });
      mockParseMimeBody.mockImplementationOnce(jest.requireActual("@workspace/calendar-core/mail-mime-parser").parseMailMimeContent);
      const result = await decryptMailMessage("pictures", "-----BEGIN PGP MESSAGE-----");
      expect(result.html).toBe('<img src="data:image/png;base64,iVBORw0KGgo=">');
      expect(result.attachments?.map((attachment) => attachment.name)).toEqual(["unplaced.png"]);
    });

    it("reads an inline HTML-only mail as HTML without its source as text", async () => {
      const mime = "Content-Type: text/html\r\n\r\n<p>HTML only</p>";
      mockReadMessage.mockResolvedValueOnce({});
      mockDecrypt.mockResolvedValueOnce({ data: mime, signatures: [] });
      mockParseMimeBody.mockImplementationOnce(jest.requireActual("@workspace/calendar-core/mail-mime-parser").parseMailMimeContent);
      const result = await decryptMailMessage("inline-html-only", "-----BEGIN PGP MESSAGE-----");
      expect(result.plaintext).toBeNull();
      expect(result.html).toBe("<p>HTML only</p>");
      expect(result.rawMimeFallback).toBeUndefined();
    });

    it("reports unverified signature when no sender key is provided", async () => {
      mockReadMessage.mockResolvedValueOnce({});
      mockDecrypt.mockResolvedValueOnce({
        data: "Hello",
        signatures: [{ verified: Promise.resolve(true) }],
      });

      const result = await decryptMailMessage(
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

      const result = await decryptMailMessage(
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

      const result = await decryptMailMessage(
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

      const result = await decryptMailMessage(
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

      const result = await decryptMailMessage(
        "msg-005",
        "-----BEGIN PGP MESSAGE-----",
      );
      expect(result.plaintext).toBe("Binary content");
    });

    it("throws and propagates errors from ensureVaultLoaded", async () => {
      // Override beforeEach setup — test a failure path
      jest.resetAllMocks();
      mockGetVaultBackup.mockRejectedValueOnce({
        error: "Service Unavailable",
        message: "Service unavailable",
        statusCode: 503,
      });

      await expect(
        decryptMailMessage("msg-006", "-----BEGIN PGP MESSAGE-----"),
      ).rejects.toThrow(/vault backup/i);
    });
  });

  describe("vault cache", () => {
    it("starts locked", () => {
      expect(isVaultLoaded()).toBe(false);
    });

    it("keeps the opened vault and its fingerprint current", async () => {
      mockSuccessfulVaultLoad();
      const opened = await ensureVaultLoaded();

      expect(isVaultLoaded()).toBe(true);
      expect(isMailVaultCurrent(opened)).toBe(true);
      expect(opened.vault.publicKeyFingerprint).toBe(
        MOCK_VAULT.publicKeyFingerprint,
      );
    });

    it("lets a send in progress go on while a label is saved, and still ends it at sign-out", async () => {
      mockSuccessfulVaultLoad(3);
      const sending = await ensureVaultLoaded();
      mockUpsertAccountVaultBackup.mockResolvedValue({});
      await saveVaultLabels(() => [{ id: "work", name: "Work", color: "blue" }]);

      expect(await ensureVaultLoaded()).not.toBe(sending);
      expect(isMailVaultCurrent(sending)).toBe(true);
      await closeSessionData();
      expect(isMailVaultCurrent(sending)).toBe(false);
    });

    it("keeps every one of several quick label changes", async () => {
      mockSuccessfulVaultLoad(3);
      await ensureVaultLoaded();
      mockUpsertAccountVaultBackup.mockResolvedValue({});
      const add = (id: string) => saveVaultLabels((labels) => [...labels, { id, name: id, color: "blue" }]);

      await Promise.all([add("work"), add("travel")]);
      expect(getVaultLabels().map(({ id }) => id)).toEqual(["work", "travel"]);
    });

    it("never saves a waiting label change to the vault opened after it", async () => {
      mockSuccessfulVaultLoad(3);
      await ensureVaultLoaded();
      const waiting = saveVaultLabels(() => []);
      clearVaultCache();
      await expect(waiting).rejects.toThrow("Mail encryption session changed.");
      expect(mockUpsertAccountVaultBackup).not.toHaveBeenCalled();
    });

    it("saves labels after the cache was cleared, also when an earlier save never ended", async () => {
      mockSuccessfulVaultLoad(3);
      await ensureVaultLoaded();
      mockUpsertAccountVaultBackup.mockReturnValueOnce(new Promise(() => undefined));
      saveVaultLabels(() => []).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mockUpsertAccountVaultBackup).toHaveBeenCalledTimes(1);
      clearVaultCache();
      mockSuccessfulVaultLoad(3);
      await ensureVaultLoaded();
      mockUpsertAccountVaultBackup.mockResolvedValue({});
      await saveVaultLabels(() => [{ id: "work", name: "Work", color: "blue" }]);
      expect(getVaultLabels().map(({ id }) => id)).toEqual(["work"]);
    });

    it("invalidates the opened vault when the cache is cleared", async () => {
      mockSuccessfulVaultLoad();
      const opened = await ensureVaultLoaded();

      clearVaultCache();
      expect(isVaultLoaded()).toBe(false);
      expect(isMailVaultCurrent(opened)).toBe(false);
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

    it.each([
      ["HTML alone", "Content-Type: text/html\r\n\r\n<p>HTML only</p>", "<p>HTML only</p>", []],
      [
        "a photo alone",
        "Content-Type: image/png; name=trail.png\r\nContent-Disposition: inline\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0KGgo=\r\n",
        null,
        ["trail.png"],
      ],
    ])("reads %s without its MIME source as text", async (_name, mime, html, files) => {
      mockExtractBlobId.mockReturnValue("blob-html-only");
      mockGetBlobAsText.mockResolvedValueOnce("-----BEGIN PGP MESSAGE-----");
      mockReadMessage.mockResolvedValueOnce({});
      mockDecrypt.mockResolvedValueOnce({ data: mime, signatures: [] });
      mockParseMimeBody.mockImplementationOnce(jest.requireActual("@workspace/calendar-core/mail-mime-parser").parseMailMimeContent);
      const result = await decryptPgpMimeMessage(buildRuntime(), "structured-html-only", MOCK_BODY_STRUCTURE);
      expect(result).toMatchObject({ plaintext: null, html });
      expect(result.rawMimeFallback).toBeUndefined();
      expect(result.truncated).toBeUndefined();
      expect(result.attachments?.map((file) => file.name)).toEqual(files);
    });

    it("keeps an invitation that came as a calendar part, as text and named as a file", async () => {
      const mime = 'Content-Type: multipart/alternative; boundary="a"\r\n\r\n--a\r\nContent-Type: text/plain\r\n\r\nTrail walk\r\n--a\r\nContent-Type: text/calendar; method=REQUEST\r\n\r\nBEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n--a--\r\n';
      mockExtractBlobId.mockReturnValue("blob-invitation");
      mockGetBlobAsText.mockResolvedValueOnce("-----BEGIN PGP MESSAGE-----");
      mockReadMessage.mockResolvedValueOnce({});
      mockDecrypt.mockResolvedValueOnce({ data: mime, signatures: [] });
      mockParseMimeBody.mockImplementationOnce(jest.requireActual("@workspace/calendar-core/mail-mime-parser").parseMailMimeContent);
      const { attachments } = await decryptPgpMimeMessage(buildRuntime(), "invitation", MOCK_BODY_STRUCTURE);
      expect(attachments).toMatchObject([{ name: "invite.ics", type: "text/calendar", content: "BEGIN:VCALENDAR\nEND:VCALENDAR", unlisted: true }]);
      expect(resolveDisplayAttachments({ encryption: "pgp_mime", isDecrypting: false, decryptSucceeded: true, decryptedAttachments: attachments })).toEqual(attachments);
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

    it("says in plain words that the ciphertext cannot be located", async () => {
      mockExtractBlobId.mockReturnValue(null);

      const runtime = buildRuntime();
      await expect(
        decryptPgpMimeMessage(runtime, "msg-mime-004", MOCK_BODY_STRUCTURE as any),
      ).rejects.toThrow(/^This message's encrypted content could not be found\.$/);
    });

    it.each([
      [new Error("Network timeout"), "This message's encrypted content could not be loaded. Check your connection and try again.", { errorName: "Error", statusCode: undefined }],
      [new JmapHttpStatusError(404, "Not here: blob-xyz"), "This message is no longer in your mailbox. It may have been deleted on another device.", { errorName: "JmapHttpStatusError", statusCode: 404 }],
    ])("says why the ciphertext did not load and logs only the kind of failure: %s", async (failure, sentence, logged) => {
      mockExtractBlobId.mockReturnValue("blob-xyz");
      mockGetBlobAsText.mockRejectedValueOnce(failure);
      mockLogWarn.mockClear();

      await expect(decryptPgpMimeMessage(buildRuntime(), "msg-mime-005", MOCK_BODY_STRUCTURE)).rejects.toThrow(new Error(sentence));
      expect(mockLogWarn.mock.calls).toEqual([[expect.any(String), logged]]);
      expect(JSON.stringify(mockLogWarn.mock.calls)).not.toMatch(/Network timeout|Not here|blob-xyz|msg-mime-005/);
    });
  });
});
