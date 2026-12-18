import { registerAccountKeyRing } from "@workspace/e2ee";
import { bootstrapMailboxForAccount } from "./account-bootstrap";

jest.mock("@workspace/logger", () => ({
  createLogger: () => ({
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
  }),
}));

const mockGetMailConfig = jest.fn();
const mockGetMailAccountStatus = jest.fn();
const mockBootstrapAccountMailbox = jest.fn();
jest.mock("@workspace/native-core/lib/api", () => ({
  mailApiService: {
    getConfig: () => mockGetMailConfig(),
    getAccountStatus: () => mockGetMailAccountStatus(),
    bootstrapAccountMailbox: (...args: unknown[]) =>
      mockBootstrapAccountMailbox(...args),
  },
}));

const mockWrapVaultSecret = jest.fn(
  async (secret: string): Promise<string | null> => `wrapped:${secret}`,
);
jest.mock("./vault-secret", () => ({
  generateVaultSecret: () => "sealed-secret",
  wrapVaultSecret: (secret: string) => mockWrapVaultSecret(secret),
}));

const mockCreateEncryptedMailVault = jest.fn();
jest.mock("./native-vault-crypto", () => ({
  createEncryptedMailVault: (...args: unknown[]) =>
    mockCreateEncryptedMailVault(...args),
}));

let mockSession: { userId: string; accountKey: object } | null = null;
jest.mock("@workspace/native-core/lib/e2ee-session", () => ({
  getActiveE2eeSession: () => mockSession,
}));

const mockGenerateKey = jest.fn();
const mockReadKey = jest.fn();
jest.mock("openpgp", () => ({
  enums: { publicKey: { mlKem768X25519: 35, mlDsa65Ed25519: 30 } },
  generateKey: (...args: unknown[]) => mockGenerateKey(...args),
  readKey: (...args: unknown[]) => mockReadKey(...args),
}));

describe("bootstrapMailboxForAccount", () => {
  beforeEach(() => {
    jest.resetAllMocks();

    mockSession = { userId: "user-1", accountKey: {} };
    registerAccountKeyRing(mockSession.accountKey as CryptoKey, []);
    mockWrapVaultSecret.mockImplementation(
      async (secret: string) => `wrapped:${secret}`,
    );
    mockGetMailConfig.mockResolvedValue({
      defaultDomain: "example.com",
      discoveryBaseUrl: "https://mail.example.com",
      signupEnabled: true,
      oauth: {},
    });
    mockGetMailAccountStatus.mockResolvedValue({
      email: "alice@example.com",
      displayName: "Alice",
      provisioned: false,
    });
    mockGenerateKey.mockResolvedValue({
      privateKey: "PRIVATE_KEY",
      publicKey: "PUBLIC_KEY",
    });
    mockReadKey.mockResolvedValue({
      getFingerprint: () => "abcd1234",
    });
    mockCreateEncryptedMailVault.mockResolvedValue({
      encryptedVaultB64: "vault-b64",
      kdf: "argon2id",
      kdfParams: {
        saltB64: "salt",
        memoryKiB: 8192,
        iterations: 1,
        parallelism: 1,
      },
    });
    mockBootstrapAccountMailbox.mockResolvedValue({
      email: "alice@example.com",
      displayName: "Alice",
      stalwartAccountId: "acct-1",
      stalwartPublicKeyId: "pk-1",
      fingerprint: "ABCD1234",
      encryptionAtRestEnabled: true,
    });
  });

  it("seals a random vault secret and never uses server key material", async () => {
    await bootstrapMailboxForAccount({
      userId: "user-1",
      email: "Alice@example.com",
      displayName: "Alice",
    });

    expect(mockGenerateKey).toHaveBeenCalledWith(
      expect.objectContaining({
        passphrase: "sealed-secret",
        userIDs: [{ name: "Alice", email: "alice@example.com" }],
      }),
    );
    expect(mockCreateEncryptedMailVault).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        email: "alice@example.com",
        publicKeyFingerprint: "ABCD1234",
      }),
      "sealed-secret",
    );
    expect(mockBootstrapAccountMailbox).toHaveBeenCalledWith(
      expect.objectContaining({
        algorithm: "openpgp",
        fingerprint: "ABCD1234",
        encryptedVaultB64: "vault-b64",
        wrappedSecret: "wrapped:sealed-secret",
        wrapAlgorithm: "e2ee-account-key-v2",
      }),
    );
  });

  it("refuses to provision when the secret cannot be sealed", async () => {
    mockWrapVaultSecret.mockResolvedValueOnce(null);

    await expect(
      bootstrapMailboxForAccount({
        userId: "user-1",
        email: "alice@example.com",
        displayName: "Alice",
      }),
    ).rejects.toThrow("encryption keys");

    expect(mockBootstrapAccountMailbox).not.toHaveBeenCalled();
  });

  it("stops setup before generating mail keys for a retired account root", async () => {
    mockSession = { userId: "user-1", accountKey: {} };
    await expect(
      bootstrapMailboxForAccount({
        userId: "user-1",
        email: "alice@example.com",
      }),
    ).rejects.toThrow("Mailbox setup requires the current account key");
    expect(mockWrapVaultSecret).not.toHaveBeenCalled();
    expect(mockGenerateKey).not.toHaveBeenCalled();
    expect(mockBootstrapAccountMailbox).not.toHaveBeenCalled();
  });

  it("never provisions with a secret sealed under another account's key", async () => {
    mockSession = { userId: "someone-else", accountKey: {} };
    await expect(
      bootstrapMailboxForAccount({
        userId: "user-1",
        email: "alice@example.com",
      }),
    ).rejects.toThrow("encryption keys");

    mockSession = { userId: "user-1", accountKey: {} };
    registerAccountKeyRing(mockSession.accountKey as CryptoKey, []);
    mockCreateEncryptedMailVault.mockImplementationOnce(async () => {
      mockSession = { userId: "user-2", accountKey: {} };
      return {
        encryptedVaultB64: "vault-b64",
        kdf: "argon2id",
        kdfParams: {
          saltB64: "salt",
          memoryKiB: 8192,
          iterations: 1,
          parallelism: 1,
        },
      };
    });
    await expect(
      bootstrapMailboxForAccount({
        userId: "user-1",
        email: "alice@example.com",
      }),
    ).rejects.toThrow("Your account changed during mailbox setup.");
    expect(mockBootstrapAccountMailbox).not.toHaveBeenCalled();
  });
});
