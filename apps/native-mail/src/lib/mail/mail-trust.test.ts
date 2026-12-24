import { generatePostQuantumMailKey } from "@workspace/calendar-core/mail-key-rotation";
import {
  afterAll,
  afterEach,
  beforeEach,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  getMailReadLimitNotice,
  MAX_MAIL_MIME_HEADER_BYTES,
} from "@workspace/calendar-core/mail-mime-limits";
import * as openpgp from "openpgp";
import { MailTrustStore } from "../../../../../packages/calendar-client/test-fixtures/mail-trust";
import {
  activateSessionData,
  closeSessionData,
  suspendSessionData,
  captureSessionDataScope,
  isSessionDataScopeCurrent,
} from "@workspace/native-core/lib/session-data-lifecycle";
import {
  getActiveE2eeSession,
  setActiveE2eeSession,
} from "@workspace/native-core/lib/e2ee-session";
import { queryClient } from "@workspace/native-core/providers/QueryProvider";
import { mailSignerReviewError, resolveMailServerPolicy } from "@workspace/calendar-core";
import { StalwartJmapClient } from "./jmap-client";
import * as mailCrypto from "./mail-crypto";
import { resolveOutgoingMessageBody } from "./outgoing-message-crypto";
import {
  clearVaultCache,
  ensureVaultLoaded,
  decryptPgpMimeMessage,
} from "./mail-crypto";
import { holdVaultUnlock, releaseVaultUnlock } from "./vault-unlock-gate";
import {
  clearSenderKeyCache,
  resolveSenderVerification,
  decryptEncryptedMessage,
} from "./mail-sender-key";
import {
  resealSavedMailKeys,
  resolveTrustedMailRecipient,
  mailTrustReviewBridge,
} from "./mail-trust";
import type { UserKeyVault } from "./native-vault-crypto";
import type { MailRuntime } from "./mail-runtime";
import { accountWithHistory } from "../../../../../packages/e2ee/src/__tests__/account-key-fixture";
import { createE2eeModule, parseEncryptedJsonPayload } from "@workspace/e2ee";
import { createNativeCryptoProvider } from "@workspace/native-core/lib/native-crypto-provider";
import { loadStalwart110MailFixtures } from "../../../../../packages/calendar-core/test-fixtures/stalwart-1.1.0-mail/fixture-loader";

jest.mock("react-native", () => ({
  Platform: { OS: "ios" },
  AppState: { addEventListener: () => ({ remove: () => undefined }) },
}));
jest.mock("@workspace/calendar-core", () => ({
  ...jest.requireActual<typeof import("@workspace/calendar-core")>(
    "@workspace/calendar-core",
  ),
  MAIL_KEY_CONTINUITY_ENABLED: true,
}));
let mockVault: UserKeyVault;
let mockCachedPrivateKey = "";
const mockTrust = new MailTrustStore();
let mockAnchor: string | null = null;
let mockCiphertext = "";
const mockDirectory =
  jest.fn<() => Promise<{ publicKeyArmored: string; fingerprint: string }>>();
const mockRead = jest.fn(mockTrust.read);
const mockFetchRecord = jest.fn(mockTrust.fetchRecord);
const mockWrite = jest.fn(mockTrust.write);
const mockInventory = {
  accountKeyVersion: 2,
  counts: [
    { kind: "mailTrustDirectory", total: 1, generationOne: 1, unclassified: 0 },
  ],
};
const mockCount = jest.fn(async () => mockInventory);
jest.mock("@workspace/native-core/lib/api", () => ({
  httpClient: {
    get: (path: string) =>
      path === "/api/e2ee/retained-content" ? mockCount() : mockRead(),
    post: (...args: Parameters<typeof mockFetchRecord>) => mockFetchRecord(...args),
    put: (...args: Parameters<typeof mockWrite>) => mockWrite(...args),
  },
  mailApiService: {
    getRecipientKey: () => mockDirectory(),
    getAccountVaultBackup: async () => ({
      email: "fixture@solace.test",
      vaultVersion: mockVault?.vaultVersion ?? 1,
      encryptedVaultB64: "SYNTHETIC-vault-boundary",
      kdf: "argon2id",
      kdfParams: {
        saltB64: "synthetic-salt",
        memoryKiB: 8192,
        iterations: 1,
        parallelism: 1,
      },
      wrappedSecret: "SYNTHETIC-wrapped-secret",
    }),
    upsertAccountVaultBackup: jest.fn(),
  },
}));
jest.mock("./mail-api", () => ({}));
jest.mock("@workspace/logger", () => ({
  createLogger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));
jest.mock("@workspace/native-core/lib/constants", () => ({
  API_BASE_URL: "https://api.example.test",
  SECURE_STORE_KEYS: {
    MAIL_TRUST_ESTABLISHMENT: "SYNTHETIC-mail-trust-anchor",
  },
}));
jest.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: "SYNTHETIC-this-device-only",
  getItemAsync: async () => mockAnchor,
  setItemAsync: async (_key: string, value: string) => {
    mockAnchor = value;
  },
  deleteItemAsync: async () => {
    mockAnchor = null;
  },
}));
jest.mock("./vault-secret", () => ({
  unwrapVaultSecret: async () => "SYNTHETIC-secret",
}));
jest.mock("./native-vault-crypto", () => ({
  unlockEncryptedMailVault: async () => mockVault,
  createEncryptedMailVault: jest.fn(),
}));
jest.mock("./mail-password-cache", () => ({
  loadCachedPrivateKey: async () => mockCachedPrivateKey,
  saveCachedPrivateKey: jest.fn(),
}));

const fixtures = loadStalwart110MailFixtures();
const mockNetwork = jest
  .spyOn(globalThis, "fetch")
  .mockRejectedValue(
    new Error("Mail trust fixtures must never reach the network."),
  );
const client = new StalwartJmapClient({
  baseUrl: "https://mail.example.test",
  accessToken: "SYNTHETIC",
  fetcher: async () => {
    throw new Error("No network is allowed in synthetic trust tests");
  },
});
jest
  .spyOn(client, "getBlobAsText")
  .mockImplementation(async () => mockCiphertext);
const runtime: MailRuntime = {
  config: {
    defaultDomain: "mime-probe-6e3bc9.solace.test",
    discoveryBaseUrl: "https://mail.example.test",
    signupEnabled: true,
    oauth: { mailTokenEndpoint: "/synthetic" },
  },
  client,
  session: {
    accounts: {},
    primaryAccounts: {},
    apiUrl: "https://mail.example.test/jmap/",
    username: fixtures.keyFor("ecc").email,
  },
  accountId: "synthetic-account",
  identities: [
    {
      id: "synthetic-primary",
      email: fixtures.keyFor("ecc").email,
      name: "Synthetic",
    },
    { id: "synthetic-alias", email: "alias@custom.test", name: "Synthetic" },
  ],
  pickerIdentities: [],
  mailboxes: [],
  encryptedAtRest: true,
  mailServerPolicy: resolveMailServerPolicy({}),
};
function current() {
  const scope = captureSessionDataScope("synthetic-user");
  return () => isSessionDataScopeCurrent(scope);
}
beforeEach(async () => {
  await closeSessionData();
  activateSessionData("synthetic-user");
  clearVaultCache();
  clearSenderKeyCache();
  queryClient.clear();
  mockTrust.records.clear();
  mockFetchRecord.mockClear();
  mockTrust.row = null;
  mockAnchor = null;
  mockWrite.mockClear();
  mockDirectory.mockReset();
  const key = fixtures.keyFor("ecc");
  mockVault = {
    userId: "synthetic-user",
    email: key.email,
    publicKeyArmored: key.publicKeyArmored,
    publicKeyFingerprint: key.fingerprint,
    encryptedPrivateKeyArmored: key.privateKeyArmored,
    kdf: "argon2id",
    kdfParams: {
      saltB64: "synthetic",
      memoryKiB: 8192,
      iterations: 1,
      parallelism: 1,
    },
    vaultVersion: 1,
    createdAt: "2026-11-10T00:00:00.000Z",
  };
  mockCachedPrivateKey = key.privateKeyArmored;
  const accountKey = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  setActiveE2eeSession({
    userId: "synthetic-user",
    deviceId: "synthetic-device",
    accountKey,
    blindIndexKey: accountKey,
  });
  await ensureVaultLoaded();
  mockDirectory.mockResolvedValue({
    publicKeyArmored: fixtures.keyFor("sender").publicKeyArmored,
    fingerprint: fixtures.keyFor("unrelated").fingerprint,
  });
});
it("commits an opaque native pin derived from the actual key rather than the directory fingerprint", async () => {
  const sender = fixtures.keyFor("sender");
  const result = await resolveTrustedMailRecipient(
    runtime,
    sender.email,
    current(),
  );
  expect((await openpgp.readKey({ armoredKey: result })).getFingerprint()).toBe(
    sender.fingerprint.toLowerCase(),
  );
  expect(mockWrite).toHaveBeenCalledTimes(1);
  expect(mockTrust.row).not.toContain(sender.email);
  expect(mockAnchor).not.toContain("established");
});
it("native reading never establishes trust and verifies from the existing pin despite a substituted directory", async () => {
  const sender = fixtures.keyFor("sender");
  const { senderPublicKeyArmored: unseen } = await resolveSenderVerification(
    runtime,
    sender.email,
  );
  expect(
    unseen && (await openpgp.readKey({ armoredKey: unseen })).getFingerprint(),
  ).toBe(sender.fingerprint.toLowerCase());
  expect(mockDirectory).toHaveBeenCalledTimes(1);
  expect(mockWrite).not.toHaveBeenCalled();
  await resolveTrustedMailRecipient(runtime, sender.email, current());
  clearSenderKeyCache();
  mockDirectory.mockClear();
  mockDirectory.mockResolvedValue({
    publicKeyArmored: fixtures.keyFor("unrelated").publicKeyArmored,
    fingerprint: "forged",
  });
  const verification = await resolveSenderVerification(runtime, sender.email);
  const key = verification.senderPublicKeyArmored;
  const record = fixtures.records.find(
    (item) => item.name === "ecc-structured",
  );
  if (!record) throw new Error("Synthetic fixture missing");
  mockCiphertext = fixtures.readCiphertext(record);
  const result = await decryptPgpMimeMessage(
    runtime,
    record.message.id,
    record.message.bodyStructure,
    key,
  );
  expect(result.signatureVerificationState).toBe("verified");
  expect(mockDirectory).toHaveBeenCalledTimes(1);
  expect(verification.senderKeyTrustState?.kind).toBe("key_changed");
  expect(mockWrite).toHaveBeenCalledTimes(1);
});
it("keeps a native pin on cancellation and commits only explicit reviewed replacement", async () => {
  const sender = fixtures.keyFor("sender");
  await resolveTrustedMailRecipient(runtime, sender.email, current());
  const saved = mockTrust.row;
  mockDirectory.mockResolvedValue({
    publicKeyArmored: fixtures.keyFor("unrelated").publicKeyArmored,
    fingerprint: "forged",
  });
  let unsubscribe = mailTrustReviewBridge.subscribe(async () => "cancel");
  await expect(
    resolveTrustedMailRecipient(runtime, sender.email, current()),
  ).rejects.toMatchObject({ problem: { kind: "changed" } });
  expect(mockTrust.row).toBe(saved);
  unsubscribe();
  unsubscribe = mailTrustReviewBridge.subscribe(async () => "approve");
  const approved = await resolveTrustedMailRecipient(
    runtime,
    sender.email,
    current(),
  );
  unsubscribe();
  expect(
    (await openpgp.readKey({ armoredKey: approved })).getFingerprint(),
  ).toBe(fixtures.keyFor("unrelated").fingerprint.toLowerCase());
});
it("invalidates native pending lookups synchronously when the account suspends", async () => {
  let entered: (() => void) | undefined;
  let resume:
    | ((key: { publicKeyArmored: string; fingerprint: string }) => void)
    | undefined;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  mockDirectory.mockImplementationOnce(() => {
    entered?.();
    return new Promise((resolve) => {
      resume = resolve;
    });
  });
  const result = resolveTrustedMailRecipient(
    runtime,
    fixtures.keyFor("sender").email,
    current(),
  );
  const rejected = expect(result).rejects.toThrow("session changed");
  await started;
  suspendSessionData();
  resume?.({
    publicKeyArmored: fixtures.keyFor("sender").publicKeyArmored,
    fingerprint: "forged",
  });
  await rejected;
  expect(mockWrite).not.toHaveBeenCalled();
});
it("resolves an own alias locally without directory or trust writes", async () => {
  const key = await resolveTrustedMailRecipient(
    runtime,
    " ALIAS@CUSTOM.TEST ",
    current(),
  );
  expect((await openpgp.readKey({ armoredKey: key })).getFingerprint()).toBe(
    fixtures.keyFor("ecc").fingerprint.toLowerCase(),
  );
  expect(mockDirectory).not.toHaveBeenCalled();
  expect(mockWrite).not.toHaveBeenCalled();
});

it("the production native sealer waits for continuity before real anonymous encryption", async () => {
  const generated = await Promise.all(
    [fixtures.keyFor("ecc").email, fixtures.keyFor("sender").email].map(
      async (email) => {
        const keys = await generatePostQuantumMailKey(
          {
            userIDs: [{ name: "Synthetic current mail", email }],
            passphrase: "synthetic-trust-secret",
          },
          openpgp,
        );
        const privateKey = await openpgp.decryptKey({
          privateKey: await openpgp.readPrivateKey({
            armoredKey: keys.privateKey,
          }),
          passphrase: "synthetic-trust-secret",
        });
        return { ...keys, privateKey };
      },
    ),
  );
  const [writer, recipient] = generated;
  if (!writer || !recipient || !mockVault)
    throw new Error("Current mail fixtures missing");
  mockVault = {
    ...mockVault,
    vaultVersion: 3,
    publicKeyArmored: writer.publicKey,
    publicKeyFingerprint: writer.privateKey.getFingerprint(),
    encryptedPrivateKeyArmored: writer.privateKey.armor(),
  };
  mockCachedPrivateKey = writer.privateKey.armor();
  clearVaultCache();
  await ensureVaultLoaded();
  mockDirectory.mockResolvedValue({
    publicKeyArmored: recipient.publicKey,
    fingerprint: recipient.privateKey.getFingerprint(),
  });
  const original = mailCrypto.encryptForRecipients;
  const encrypt = jest
    .spyOn(mailCrypto, "encryptForRecipients")
    .mockImplementation(async (input) => {
      expect(mockWrite).toHaveBeenCalledTimes(1);
      expect(mockTrust.row?.startsWith("mt1.")).toBe(true);
      return original(input);
    });
  const result = await resolveOutgoingMessageBody({
    runtime,
    recipients: [fixtures.keyFor("sender").email],
    plaintext: "SYNTHETIC native pipeline",
  });
  expect(result.kind).toBe("inline");
  expect(encrypt).toHaveBeenCalledTimes(1);
  const encrypted = await openpgp.readMessage({
    armoredMessage: result.textBody,
  });
  expect(
    encrypted
      .getEncryptionKeyIDs()
      .every((id) => id.toHex() === "0000000000000000"),
  ).toBe(true);
  const opened = await openpgp.decrypt({
    message: encrypted,
    decryptionKeys: recipient.privateKey,
    verificationKeys: await openpgp.readKey({ armoredKey: writer.publicKey }),
  });
  expect(String(opened.data)).toContain("SYNTHETIC native pipeline");
  await expect(opened.signatures[0]?.verified).resolves.toBe(true);
  encrypt.mockRestore();
});
it("a cancelled native replacement reaches neither encryption nor plaintext upload", async () => {
  await resolveTrustedMailRecipient(
    runtime,
    fixtures.keyFor("sender").email,
    current(),
  );
  mockDirectory.mockResolvedValue({
    publicKeyArmored: fixtures.keyFor("unrelated").publicKeyArmored,
    fingerprint: "forged",
  });
  const unsubscribe = mailTrustReviewBridge.subscribe(async () => "cancel");
  const encrypt = jest.spyOn(mailCrypto, "encryptForRecipients");
  const upload = jest.spyOn(client, "uploadBlob");
  await expect(
    resolveOutgoingMessageBody({
      runtime,
      recipients: [fixtures.keyFor("sender").email],
      plaintext: "SYNTHETIC",
      mimeAttachments: [
        {
          filename: "synthetic.txt",
          contentType: "text/plain",
          content: new TextEncoder().encode("SYNTHETIC attachment"),
        },
      ],
    }),
  ).rejects.toMatchObject({ problem: { kind: "changed" } });
  unsubscribe();
  expect(encrypt).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
  encrypt.mockRestore();
  upload.mockRestore();
});
it("never treats a recipient whose key this device saved as outside Solace", async () => {
  const pinned = fixtures.keyFor("sender").email;
  await resolveTrustedMailRecipient(runtime, pinned, current());
  const encrypt = jest.spyOn(mailCrypto, "encryptForRecipients");
  const upload = jest.spyOn(client, "uploadBlob");
  await expect(
    resolveOutgoingMessageBody({
      runtime: { ...runtime, config: { ...runtime.config, defaultDomain: "solace.test" } },
      recipients: ["outside@example.test", pinned.toUpperCase()],
      plaintext: "SYNTHETIC",
    }),
  ).rejects.toThrow("Someone on this message has a saved encryption key");
  expect(encrypt).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
  encrypt.mockRestore();
  upload.mockRestore();
});

afterEach(() => {
  expect(mockNetwork).not.toHaveBeenCalled();
});

afterAll(async () => {
  mockNetwork.mockRestore();
  await closeSessionData();
  setActiveE2eeSession(null);
  queryClient.clear();
});

it("native read status distinguishes a changed directory and rejects its forged signature without pin writes", async () => {
  const sender = fixtures.keyFor("sender");
  await resolveTrustedMailRecipient(runtime, sender.email, current());
  mockDirectory.mockResolvedValue({
    publicKeyArmored: fixtures.keyFor("unrelated").publicKeyArmored,
    fingerprint: sender.fingerprint,
  });
  const armoredMessage = await openpgp.encrypt({
    message: await openpgp.createMessage({
      text: "SYNTHETIC forged directory signature",
    }),
    encryptionKeys: await openpgp.readKey({
      armoredKey: fixtures.keyFor("ecc").publicKeyArmored,
    }),
    signingKeys: await openpgp.readPrivateKey({
      armoredKey: fixtures.keyFor("unrelated").privateKeyArmored,
    }),
    format: "armored",
  });
  const result = await decryptEncryptedMessage(runtime, {
    id: "synthetic-forged",
    from: [{ email: sender.email }],
    textBody: [{ partId: "text" }],
    bodyValues: { text: { value: armoredMessage } },
  });
  expect(result.signatureVerificationState).toBe("failed");
  expect(result.senderKeyTrustState?.kind).toBe("key_changed");
  expect(mockWrite).toHaveBeenCalledTimes(1);
});

it("refuses real native oversized decrypted MIME headers instead of returning raw content", async () => {
  const sender = fixtures.keyFor("sender");
  await resolveTrustedMailRecipient(runtime, sender.email, current());
  const armored = await openpgp.encrypt({
    message: await openpgp.createMessage({
      text: `Content-Type: text/plain\r\nX-Synthetic: ${"x".repeat(MAX_MAIL_MIME_HEADER_BYTES + 1)}\r\n\r\nSYNTHETIC raw content must not render`,
    }),
    encryptionKeys: await openpgp.readKey({
      armoredKey: fixtures.keyFor("ecc").publicKeyArmored,
    }),
    signingKeys: await openpgp.readPrivateKey({
      armoredKey: sender.privateKeyArmored,
    }),
    format: "armored",
  });
  const read = decryptEncryptedMessage(runtime, {
    id: "synthetic-overlimit",
    from: [{ email: sender.email }],
    textBody: [{ partId: "text" }],
    bodyValues: { text: { value: armored } },
  });
  await expect(read).rejects.toBeInstanceOf(Error);
  const error = await read.catch((value: unknown) => value);
  expect(getMailReadLimitNotice(error)).toBe(
    "This message is too large or complex to open here.",
  );
});

it("reuses the native read-only sender directory cache without mutating trust", async () => {
  const sender = fixtures.keyFor("sender");
  await resolveTrustedMailRecipient(runtime, sender.email, current());
  mockDirectory.mockClear();
  const writes = mockWrite.mock.calls.length;
  await resolveSenderVerification(runtime, sender.email);
  await resolveSenderVerification(runtime, sender.email);
  expect(mockDirectory).toHaveBeenCalledTimes(1);
  expect(mockWrite).toHaveBeenCalledTimes(writes);
});

it("waits for warm-start encryption unlock before checking sender history", async () => {
  const session = getActiveE2eeSession();
  clearVaultCache();
  holdVaultUnlock();
  setActiveE2eeSession(null);
  const read = resolveSenderVerification(
    runtime,
    fixtures.keyFor("sender").email,
  );
  try {
    expect(
      await Promise.race([
        read.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 0)),
      ]),
    ).toBe(false);
  } finally {
    setActiveE2eeSession(session);
    releaseVaultUnlock();
  }
  expect((await read).senderKeyTrustState?.kind).toBe("unpinned");
  expect(mockWrite).not.toHaveBeenCalled();
});

it("does not inspect another account's sender history after warm-start unlock", async () => {
  const session = getActiveE2eeSession();
  if (!session) throw new Error("Expected a synthetic session");
  clearVaultCache();
  holdVaultUnlock();
  setActiveE2eeSession(null);
  const read = resolveSenderVerification(
    runtime,
    fixtures.keyFor("sender").email,
  );
  const rejected = expect(read).rejects.toThrow("The mail session ended.");
  await new Promise((resolve) => setTimeout(resolve, 0));
  suspendSessionData();
  activateSessionData("synthetic-other");
  setActiveE2eeSession({ ...session, userId: "synthetic-other" });
  releaseVaultUnlock();
  await rejected;
  expect(mockDirectory).not.toHaveBeenCalled();
  expect(mockWrite).not.toHaveBeenCalled();
});

it("reviews the public key in older stored mail without claiming the message was signed", async () => {
  const { externalSignedMail } = await import("../../../../../packages/calendar-core/test-fixtures/external-signed-mail");
  const { email, fingerprint, older } = await externalSignedMail();
  mockCiphertext = await openpgp.encrypt({
    message: await openpgp.createMessage({ text: older }),
    encryptionKeys: await openpgp.readKey({ armoredKey: mockVault.publicKeyArmored }),
  });
  const message = {
    id: "older-mail", from: [{ email }], receivedAt: "2024-01-02T00:00:00Z",
    bodyStructure: {
      type: "multipart/encrypted",
      subParts: [{ type: "application/pgp-encrypted" }, { type: "application/octet-stream", blobId: "stored" }],
    },
  };
  const result = await decryptEncryptedMessage(runtime, message);
  expect(result.attachments?.[0]?.name).toBe("publickey - sender - 0123");
  expect(result.signatureVerificationState).toBe("not_signed");
  expect(mockWrite).not.toHaveBeenCalled();
  const stop = mailTrustReviewBridge.subscribe(async (problem) => {
    expect(problem).toMatchObject({ kind: "trust_signer", email, newFingerprint: fingerprint });
    return "approve";
  });
  try {
    mockWrite.mockRejectedValueOnce({ statusCode: 400, message: "private response" });
    expect(await result.reviewSigner?.().catch(mailSignerReviewError)).toBe(
      "The mail server rejected the key update. The key was not saved.",
    );
    expect(mockTrust.row).toBeNull();
    expect(mockTrust.records.size).toBe(0);
    expect(await result.reviewSigner?.()).toBe(true);
  } finally {
    stop();
  }
  const reopened = await decryptEncryptedMessage(runtime, message);
  expect(reopened.reviewSigner).toBeUndefined();
  expect(reopened.signatureVerificationState).toBe("not_signed");
  expect(mockTrust.records.size).toBe(1);
});

it("requires a fingerprint review to replace an outside key, then verifies later mail with the replacement", async () => {
  const { externalSignedMail } = await import("../../../../../packages/calendar-core/test-fixtures/external-signed-mail");
  const first = await externalSignedMail();
  const next = await externalSignedMail();
  const read = async (raw: string) => {
    mockCiphertext = raw;
    return decryptEncryptedMessage(runtime, {
      id: "rotation", blobId: "raw", size: raw.length, from: [{ email: first.email }],
      attachments: [{ type: "application/pgp-signature" }],
    });
  };
  const approve = jest.fn<Parameters<typeof mailTrustReviewBridge.subscribe>[0]>().mockResolvedValue("approve");
  const stop = mailTrustReviewBridge.subscribe(approve);
  try {
    expect(await (await read(first.initial)).reviewSigner?.()).toBe(true);
    const changed = await read(next.initial);
    expect(changed.signatureVerificationState).toBe("failed");
    expect(changed.hasVerifiedSignature).toBe(false);
    expect(mockWrite).toHaveBeenCalledTimes(1);
    expect(await changed.reviewSigner?.()).toBe(true);
    expect(approve).toHaveBeenLastCalledWith({
      kind: "trust_signer", email: first.email, oldFingerprint: first.fingerprint, newFingerprint: next.fingerprint,
    });
    expect((await read(next.later)).signatureVerificationState).toBe("verified");
    expect((await read(first.later)).signatureVerificationState).toBe("failed");
    expect(mockTrust.records.size).toBe(1);
  } finally {
    stop();
  }
});

it("does not offer an attachment from raw mail with no readable body", async () => {
  const { externalSignedMail } = await import("../../../../../packages/calendar-core/test-fixtures/external-signed-mail");
  const { email, older } = await externalSignedMail();
  mockCiphertext = older.replace("Content-Type: text/plain", "Content-Type: application/octet-stream");
  await expect(decryptEncryptedMessage(runtime, {
    id: "unreadable", blobId: "original", size: mockCiphertext.length, from: [{ email }],
    attachments: [{ name: "publickey.asc", type: "application/pgp-keys" }],
  })).rejects.toThrow("Cannot verify MIME content.");
  expect(mockWrite).not.toHaveBeenCalled();
});

it("native reader checks the raw signed MIME, saves only on approval and rechecks without the key", async () => {
  const { externalSignedMail } = await import("../../../../../packages/calendar-core/test-fixtures/external-signed-mail");
  const { email, fingerprint, initial, later } = await externalSignedMail();
  const message = {
    id: "synthetic", blobId: "raw", size: initial.length, from: [{ email }],
    bodyStructure: { type: "multipart/signed", subParts: [{ type: "multipart/mixed" }, { type: "application/pgp-signature" }] },
    bodyValues: { t: { value: "Not part of the signature" } },
  };
  mockCiphertext = initial;
  mockRead.mockRejectedValueOnce({ statusCode: 503 });
  const first = await decryptEncryptedMessage(runtime, message);
  expect(first.signatureVerificationState).toBe("attached_key");
  expect(first.senderKeyTrustState?.kind).toBe("not_applicable");
  expect(first.html).toContain("<p>Hi</p>");
  expect(first.rawMimeFallback).toBeUndefined();
  expect(first.plaintext).toBeNull();
  expect(mockWrite).not.toHaveBeenCalled();
  const decide = jest.fn<Parameters<typeof mailTrustReviewBridge.subscribe>[0]>().mockResolvedValue("cancel");
  const stop = mailTrustReviewBridge.subscribe(decide);
  try {
    expect(await first.reviewSigner?.()).toBe(false);
    expect(mockWrite).not.toHaveBeenCalled();
    expect(decide).toHaveBeenCalledWith({ kind: "trust_signer", email, newFingerprint: fingerprint });
    decide.mockResolvedValue("approve");
    expect(await first.reviewSigner?.()).toBe(true);
  } finally {
    stop();
  }
  expect(mockWrite).toHaveBeenCalledTimes(1);
  expect(mockTrust.row).not.toContain(email);
  expect(mockTrust.records.size).toBe(1);
  const [recordId, encrypted] = [...mockTrust.records.entries()][0] ?? [];
  expect(encrypted).not.toContain(email);
  expect(encrypted).not.toContain(fingerprint);
  expect(encrypted).not.toContain("BEGIN PGP PUBLIC KEY BLOCK");
  mockCiphertext = later;
  const fresh = await decryptEncryptedMessage(runtime, message);
  expect(mockFetchRecord).toHaveBeenCalledWith(
    "/api/mail/trust/record", expect.objectContaining({ body: { recordId }, retries: 0 }),
  );
  expect(fresh.signatureVerificationState).toBe("verified");
  expect(fresh.reviewSigner).toBeUndefined();
  mockCiphertext = later.replace("<p>Hi", "<p>Other");
  expect((await decryptEncryptedMessage(runtime, message)).signatureVerificationState).toBe("failed");
  expect(mockDirectory).not.toHaveBeenCalled();
});

it("moves the saved keys to the current account key once, and asks nothing for an account that never replaced its key", async () => {
  await resolveTrustedMailRecipient(runtime, fixtures.keyFor("sender").email, current());
  const version = () => parseEncryptedJsonPayload(mockTrust.row?.slice(4) ?? "")?.version;
  await resealSavedMailKeys();
  expect(mockCount).not.toHaveBeenCalled();
  expect(version()).toBe(1);

  const session = getActiveE2eeSession();
  if (!session) throw new Error("Synthetic session missing");
  setActiveE2eeSession({
    ...session,
    accountKey: await accountWithHistory(createE2eeModule(createNativeCryptoProvider()), session.accountKey),
  });
  await resealSavedMailKeys();
  expect(version()).toBe(2);
  mockDirectory.mockClear();
  await expect(
    resolveTrustedMailRecipient(runtime, fixtures.keyFor("sender").email, current()),
  ).resolves.toContain("BEGIN PGP PUBLIC KEY BLOCK");
});
