import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import {
  generateLocalSearchIndexKey,
  decryptSearchShard,
  encryptSearchShard,
  type TitleIndexShardPayload,
  searchTitleIndex,
} from "@workspace/calendar-core";
import type { JmapEmailMessage, UserKeyVault } from "@/lib/mail/types";
import type { SearchShardRecord } from "@/lib/search/local-index-store";

jest.mock("@/lib/search/private-index-flags", () => ({
  isPrivateContentIndexEnabled: () => true,
}));

let mockKey: CryptoKey;
let mockRecord: SearchShardRecord | null;
const mockTitles = jest.fn();
const mockCorpus = jest.fn();
const mockDiscovery = jest.fn();
let mockMessages: JmapEmailMessage[];
jest.mock("@/lib/search/local-index-store", () => ({
  BrowserSearchIndexStore: class {
    async readKey() {
      return mockKey;
    }
    async getOrCreateKey() {
      return mockKey;
    }
    async get() {
      return mockRecord;
    }
    async put(record: SearchShardRecord) {
      mockRecord = record;
    }
  },
  TITLE_INDEX_SHARD_ID: "title-index",
  titleIndexAdditionalData: (id: string) => `title-index:${id}`,
}));
jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: {
    getEventSearchCorpus: async () => {
      mockCorpus();
      return { events: [], nextOffset: null };
    },
  },
}));
jest.mock("@/lib/mail/jmap-client", () => ({
  StalwartJmapClient: class {
    clearCachedSession() {}
    async discoverSession() {
      mockDiscovery();
      return {};
    }
    async getIdentities() { return [{ id: "synthetic-identity", email: "alice@solace.onl" }]; }
    async getMailboxes() {
      return [{ id: "inbox", name: "Inbox", role: "inbox" }];
    }
    async getMailboxMessages() {
      mockTitles();
      return { messages: mockMessages, total: mockMessages.length };
    }
    async getMessagesByIds(_session: unknown, ids: string[]) {
      return mockMessages.filter((m) => ids.includes(m.id));
    }
  },
}));
jest.mock("@/lib/mail/oauth-client", () => ({
  createMailOAuthTokenManager: () => ({ clear: jest.fn(), getAccessToken: async () => "token" }),
}));
jest.mock("@/lib/mail/api-service", () => ({
  mailDemoApiService: {
    getConfig: async () => ({
      discoveryBaseUrl: "https://mail.example.test",
      oauth: {},
    }),
    getAccountVaultBackup: jest.fn(),
    getAccountStatus: jest.fn(),
  },
}));
const mockVerificationContext = { ownerUserId: "", publicKeyArmored: "synthetic-public", fingerprint: "synthetic-fingerprint", ownAddresses: ["alice@solace.onl"] };
jest.mock("@/lib/mail/worker-client", () => ({
  mailCryptoWorkerClient: {
    getVerificationContext: () => mockVerificationContext,
    isVerificationContextCurrent: (context: unknown) => context === mockVerificationContext, loadVault: jest.fn(), decryptMessage: jest.fn() },
}));
jest.mock("@/lib/mail/vault-crypto", () => ({
  unlockEncryptedMailVault: jest.fn(),
  unlockEncryptedMailVaultWithDerivedKey: jest.fn(),
}));
jest.mock("@/lib/mail/vault-secret", () => ({ unwrapVaultSecret: jest.fn() }));
jest.mock("@/lib/mail/derived-vault-key-storage", () => ({
  getStoredDerivedVaultKey: jest.fn(),
  putStoredDerivedVaultKey: jest.fn(),
}));

import { clearMailOpenPrefetch } from "@/lib/mail/mail-open-prefetch";
import { invalidatePrivateSearch } from "@/lib/search/private-index-lifecycle";
import { mailDemoApiService } from "@/lib/mail/api-service";
import { mailCryptoWorkerClient } from "@/lib/mail/worker-client";
import {
  unlockEncryptedMailVault,
  unlockEncryptedMailVaultWithDerivedKey,
} from "@/lib/mail/vault-crypto";
import { unwrapVaultSecret } from "@/lib/mail/vault-secret";
import { getStoredDerivedVaultKey } from "@/lib/mail/derived-vault-key-storage";
import {
  setActiveE2eeSession,
  clearActiveE2eeSession,
} from "@/lib/e2ee-session";
import {
  rebuildPrivateTitleIndex,
  loadPrivateTitleIndex,
} from "@/lib/search/private-title-index";

const ARMOR = "-----BEGIN PGP MESSAGE-----\nabc\n-----END PGP MESSAGE-----";
const vault = {
  userId: "u1",
  vaultVersion: 1,
  encryptedPrivateKeyArmored: "private",
  publicKeyArmored: "public",
} as UserKeyVault;

describe("web private body index", () => {
  beforeEach(async () => {
    clearMailOpenPrefetch();
    jest.clearAllMocks();
    mockVerificationContext.ownerUserId = "";
    mockKey = await generateLocalSearchIndexKey();
    mockRecord = null;
    setActiveE2eeSession({
      userId: "u1",
      deviceId: "d1",
      accountKey: mockKey,
      blindIndexKey: mockKey,
      activatedAt: new Date(),
    });
    mockMessages = [
      {
        id: "plain",
        subject: "Plain",
        textBody: [{ partId: "t" }],
        bodyValues: { t: { value: "Readable" } },
      },
      {
        id: "encrypted",
        subject: "Encrypted",
        textBody: [{ partId: "t" }],
        bodyValues: { t: { value: ARMOR } },
      },
    ];
    jest.mocked(mailDemoApiService.getAccountVaultBackup).mockResolvedValue({
      email: "mail@example.test",
      vaultVersion: 1,
      encryptedVaultB64: "encrypted",
      kdf: "argon2id",
      kdfParams: {
        saltB64: "salt",
        memoryKiB: 8,
        iterations: 1,
        parallelism: 1,
      },
      wrappedSecret: "sealed",
      wrapAlgorithm: "e2ee-account-key-v1",
    });
    jest.mocked(getStoredDerivedVaultKey).mockResolvedValue(null);
    jest.mocked(unwrapVaultSecret).mockResolvedValue("secret");
    jest.mocked(unlockEncryptedMailVault).mockResolvedValue(vault);
    jest
      .mocked(mailCryptoWorkerClient.loadVault)
      .mockResolvedValue({ fingerprint: "fingerprint" });
    jest.mocked(mailCryptoWorkerClient.decryptMessage).mockResolvedValue({
      plaintext: null,
      html: "<p>Zeppelin plans</p>",
      hasVerifiedSignature: false,
      signatureVerificationState: "not_signed",
    });
  });

  it("uses the reader's unlocked vault without resetting its verification context", async () => {
    mockVerificationContext.ownerUserId = "u1";
    const snapshot = await rebuildPrivateTitleIndex({ accountId: "u1", queryClient: new QueryClient() });
    expect(snapshot.documents[1]?.body).toBe("Zeppelin plans");
    expect(mailDemoApiService.getAccountVaultBackup).not.toHaveBeenCalled();
    expect(mailCryptoWorkerClient.loadVault).not.toHaveBeenCalled();
  });

  it("loads the vault on a fresh calendar visit before decrypting HTML-only mail", async () => {
    let releaseVault = () => {};
    let enteredVault = () => {};
    const entered = new Promise<void>((resolve) => {
      enteredVault = resolve;
    });
    jest.mocked(mailCryptoWorkerClient.loadVault).mockImplementationOnce(() => {
      enteredVault();
      return new Promise((resolve) => {
        releaseVault = () => resolve({ fingerprint: "fingerprint" });
      });
    });
    const pending = rebuildPrivateTitleIndex({ accountId: "u1", queryClient: new QueryClient() });
    await entered;
    expect(mailCryptoWorkerClient.decryptMessage).not.toHaveBeenCalled();
    releaseVault();
    const snapshot = await pending;
    expect(mailCryptoWorkerClient.loadVault).toHaveBeenCalledWith({
      privateKeyArmored: "private",
      publicKeyArmored: "public",
      privateKeyPassphrase: "secret",
      previousPrivateKeysArmored: [],
      ownAddresses: expect.any(Array),
      ownerUserId: "u1",
    });
    expect(snapshot.pendingBodies).toBe(0);
    expect(searchTitleIndex(snapshot.documents, "zeppelin", 5)).toHaveLength(1);
    expect(snapshot.documents[1]?.body).toBe("Zeppelin plans");
  });

  it("leaves encrypted mail pending until the vault can be unlocked", async () => {
    jest.mocked(unwrapVaultSecret).mockResolvedValueOnce(null);
    const first = await rebuildPrivateTitleIndex({ accountId: "u1", queryClient: new QueryClient() });
    expect(first.pendingBodies).toBe(1);
    expect(first.loadedBodies).toBe(1);
    expect(first.documents[1]?.body).toBeUndefined();
    expect(mailCryptoWorkerClient.decryptMessage).not.toHaveBeenCalled();
    const stored = await loadPrivateTitleIndex("u1");
    expect(await loadPrivateTitleIndex("u1")).toBe(stored);
    expect((await loadPrivateTitleIndex("u2")).documents).toEqual([]);
    invalidatePrivateSearch();
    expect(await loadPrivateTitleIndex("u1")).not.toBe(stored);
    const second = await rebuildPrivateTitleIndex({ accountId: "u1", queryClient: new QueryClient(), bodiesOnly: true });
    expect(mockTitles).toHaveBeenCalledTimes(1);
    expect(mockDiscovery).toHaveBeenCalledTimes(1);
    expect(mockCorpus).toHaveBeenCalledTimes(1);
    expect(second.indexedAt).toBe(first.indexedAt);
    expect(second.coverage.titles).toEqual(first.coverage.titles);
    expect(second.documents[0]?.body).toBe(first.documents[0]?.body);
    expect(second.pendingBodies).toBe(0);
    expect(second.loadedBodies).toBe(1);
    expect(searchTitleIndex(second.documents, "zeppelin", 5)).toHaveLength(1);
  });

  it("does not load another account's vault without its encryption key", async () => {
    clearActiveE2eeSession();
    await expect(rebuildPrivateTitleIndex({ accountId: "u1", queryClient: new QueryClient() })).rejects.toThrow(
      "cancelled",
    );
    expect(mailCryptoWorkerClient.loadVault).not.toHaveBeenCalled();
  });

  it("falls back to the sealed secret when a cached derived key is stale", async () => {
    jest.mocked(getStoredDerivedVaultKey).mockResolvedValue({ extractable: false } as CryptoKey);
    jest
      .mocked(unlockEncryptedMailVaultWithDerivedKey)
      .mockRejectedValue(new Error("Stale key"));
    const snapshot = await rebuildPrivateTitleIndex({ accountId: "u1", queryClient: new QueryClient() });
    expect(unlockEncryptedMailVault).toHaveBeenCalledWith(
      "encrypted",
      "secret",
      expect.any(Object),
      expect.any(Function),
    );
    expect(snapshot.pendingBodies).toBe(0);
  });

  it("does not load a vault if the account key is cleared during unlock", async () => {
    jest.mocked(unlockEncryptedMailVault).mockImplementationOnce(async () => {
      clearActiveE2eeSession();
      return vault;
    });
    await expect(rebuildPrivateTitleIndex({ accountId: "u1", queryClient: new QueryClient() })).rejects.toThrow(
      "cancelled",
    );
    expect(mailCryptoWorkerClient.loadVault).not.toHaveBeenCalled();
    expect(mailCryptoWorkerClient.decryptMessage).not.toHaveBeenCalled();
  });
  it("keeps documents when stored coverage is malformed or from a newer version", async () => {
    const built = await rebuildPrivateTitleIndex({ accountId: "u1", queryClient: new QueryClient() });
    if (!mockRecord) throw new Error("Fixture index was not written.");
    const payload = await decryptSearchShard<TitleIndexShardPayload>(
      mockKey,
      mockRecord.shard,
      { additionalData: "title-index:u1" },
    );
    mockRecord.shard = await encryptSearchShard(
      mockKey,
      { ...payload, coverage: { version: 99 } },
      { additionalData: "title-index:u1" },
    );
    const loaded = await loadPrivateTitleIndex("u1");
    expect(loaded.documents).toEqual(built.documents);
    expect(loaded.coverage.titles.state).toBe("unknown");
  });
});
