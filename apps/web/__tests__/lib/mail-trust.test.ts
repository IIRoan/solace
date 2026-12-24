import {
  getMailReadLimitNotice,
  MAX_MAIL_MIME_HEADER_BYTES,
} from "@workspace/calendar-core/mail-mime-limits";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  jest,
} from "@jest/globals";
import * as openpgp from "openpgp";
import { MailTrustStore } from "../../../../packages/calendar-client/test-fixtures/mail-trust";
import { QueryClient } from "@tanstack/react-query";
import { StalwartJmapClient } from "@/lib/mail/jmap-client";
import {
  resolveOutgoingMessageBody,
  type ActiveMailboxState,
} from "@/lib/mail/mail-app-helpers";
import {
  getMailSecurityNotice,
  getMailSignatureNotice,
  mailSignerReviewError,
  resolveMailSignerReview,
  resolveMailServerPolicy,
} from "@workspace/calendar-core";
import { decryptMessageForCompose } from "@/lib/mail/decrypt-message-for-compose";
import { MailCryptoWorkerClient } from "@/lib/mail/worker-client-core";
import {
  getActiveE2eeSession,
  setActiveE2eeSession,
  clearActiveE2eeSession,
} from "@/lib/e2ee-session";
import { decryptJsonPayload, encryptJsonPayload } from "@/lib/e2ee-crypto";
import { generateAccountKey } from "@/lib/e2ee-crypto";
import { parseEncryptedJsonPayload } from "@workspace/e2ee";
import { accountWithHistory } from "../../../../packages/e2ee/src/__tests__/account-key-fixture";
import { loadStalwart110MailFixtures } from "../../../../packages/calendar-core/test-fixtures/stalwart-1.1.0-mail/fixture-loader";

jest.mock("@workspace/calendar-core", () => ({
  ...jest.requireActual<typeof import("@workspace/calendar-core")>(
    "@workspace/calendar-core",
  ),
  MAIL_KEY_CONTINUITY_ENABLED: true,
}));
let mockClient: MailCryptoWorkerClient;
const mockTrust = new MailTrustStore();
let mockAnchor: string | null = null;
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
jest.mock("@/lib/api-clients", () => ({
  httpClient: {
    get: (path: string) =>
      path === "/api/e2ee/retained-content" ? mockCount() : mockRead(),
    post: (...args: Parameters<typeof mockFetchRecord>) => mockFetchRecord(...args),
    put: (...args: Parameters<typeof mockWrite>) => mockWrite(...args),
  },
}));
jest.mock("@/lib/mail/api-service", () => ({
  mailDemoApiService: { getRecipientKey: () => mockDirectory() },
}));
jest.mock("@/lib/mail/mail-trust-anchor-storage", () => ({
  readMailTrustAnchor: async () => mockAnchor,
  writeMailTrustAnchor: async (_id: string, value: string) => {
    mockAnchor = value;
    return true;
  },
}));
jest.mock("@/lib/mail/worker-client", () => ({
  mailCryptoWorkerClient: {
    getVerificationContext: () => mockClient.getVerificationContext(),
    decryptMessage: (
      ...args: Parameters<MailCryptoWorkerClient["decryptMessage"]>
    ) => mockClient.decryptMessage(...args),
    isVerificationContextCurrent: (
      ...args: Parameters<
        MailCryptoWorkerClient["isVerificationContextCurrent"]
      >
    ) => mockClient.isVerificationContextCurrent(...args),
    inspectPublicKey: (
      ...args: Parameters<MailCryptoWorkerClient["inspectPublicKey"]>
    ) => mockClient.inspectPublicKey(...args),
    encryptForRecipients: (
      ...args: Parameters<MailCryptoWorkerClient["encryptForRecipients"]>
    ) => mockClient.encryptForRecipients(...args),
  },
}));

import {
  configureMailTrustQueryClient,
  resealSavedMailKeys,
  resolveTrustedMailRecipient,
  mailTrustReviewBridge,
} from "@/lib/mail/mail-trust";
import {
  resolveMailSenderVerification,
} from "@/lib/mail/mail-sender-verification";

const fixtures = loadStalwart110MailFixtures();
const mockNetwork = jest
  .spyOn(globalThis, "fetch")
  .mockRejectedValue(
    new Error("Mail trust fixtures must never reach the network."),
  );
const originalSelf = Object.getOwnPropertyDescriptor(globalThis, "self");
const owners = new Map<number, InProcessWorker>();
const scope: {
  onmessage:
    | ((event: {
        data: { requestId: number; type: string; payload?: unknown };
      }) => Promise<void>)
    | null;
  postMessage: (result: {
    requestId: number;
    error?: string;
    payload?: unknown;
  }) => void;
} = {
  onmessage: null,
  postMessage: (result) => {
    const owner = owners.get(result.requestId);
    owners.delete(result.requestId);
    owner?.onmessage?.call(
      owner,
      new MessageEvent("message", { data: result }),
    );
  },
};
class InProcessWorker extends EventTarget implements Worker {
  onmessage: Worker["onmessage"] = null;
  onmessageerror: Worker["onmessageerror"] = null;
  onerror: Worker["onerror"] = null;
  terminate() {}
  postMessage(request: { requestId: number; type: string; payload?: unknown }) {
    const handler = scope.onmessage;
    if (!handler) throw new Error("Actual worker handler unavailable");
    owners.set(request.requestId, this);
    handler({ data: request }).catch(() =>
      this.onmessageerror?.call(this, new MessageEvent("messageerror")),
    );
  }
}
let queries: QueryClient;
function context() {
  const current = mockClient.getVerificationContext();
  if (!current) throw new Error("Synthetic vault missing");
  return current;
}
async function opened() {
  const session = getActiveE2eeSession();
  if (!mockTrust.row) throw new Error("Expected real account ciphertext");
  const payload = parseEncryptedJsonPayload(mockTrust.row.slice(4));
  if (!session || !payload) throw new Error("Expected real account ciphertext");
  return decryptJsonPayload<unknown>(
    session.accountKey,
    payload,
    `mail-trust:v1:${session.userId}`,
  );
}
beforeAll(async () => {
  Object.defineProperty(globalThis, "self", {
    configurable: true,
    value: scope,
  });
  await import("@/workers/mail-crypto.worker");
});
beforeEach(async () => {
  mockNetwork.mockClear();
  clearActiveE2eeSession();
  mockTrust.records.clear();
  mockFetchRecord.mockClear();
  mockTrust.row = null;
  mockAnchor = null;
  owners.clear();
  mockDirectory.mockReset();
  mockRead.mockClear();
  mockWrite.mockClear();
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
    activatedAt: new Date(),
  });
  queries = new QueryClient();
  configureMailTrustQueryClient(queries);
  mockClient = new MailCryptoWorkerClient(() => new InProcessWorker());
  const key = fixtures.keyFor("ecc");
  const privateKey = await openpgp.encryptKey({
    privateKey: await openpgp.readPrivateKey({
      armoredKey: key.privateKeyArmored,
    }),
    passphrase: "SYNTHETIC",
  });
  await mockClient.loadVault({
    ownerUserId: "synthetic-user",
    publicKeyArmored: key.publicKeyArmored,
    privateKeyArmored: privateKey.armor(),
    privateKeyPassphrase: "SYNTHETIC",
    ownAddresses: [key.email, "alias@custom.test"],
  });
  mockDirectory.mockResolvedValue({
    publicKeyArmored: fixtures.keyFor("sender").publicKeyArmored,
    fingerprint: fixtures.keyFor("unrelated").fingerprint,
  });
});
afterEach(() => {
  expect(mockNetwork).not.toHaveBeenCalled();
});
afterAll(async () => {
  mockNetwork.mockRestore();
  queries.clear();
  await mockClient.clear();
  clearActiveE2eeSession();
  if (originalSelf) Object.defineProperty(globalThis, "self", originalSelf);
  else Reflect.deleteProperty(globalThis, "self");
});

it("establishes a parsed primary pin before releasing a web send key and ignores the directory fingerprint", async () => {
  const sender = fixtures.keyFor("sender");
  const result = await resolveTrustedMailRecipient(sender.email, context());
  expect((await openpgp.readKey({ armoredKey: result })).getFingerprint()).toBe(
    sender.fingerprint.toLowerCase(),
  );
  expect(await opened()).toMatchObject({
    version: 3,
    pins: [
      { email: sender.email, fingerprint: sender.fingerprint.toUpperCase() },
    ],
  });
  expect(mockWrite).toHaveBeenCalledTimes(1);
  expect(mockTrust.row).not.toContain(sender.email);
  expect(mockAnchor).not.toContain("established");
});
it("verifies received mail with the retained pin despite directory substitution and never establishes a pin by reading", async () => {
  const sender = fixtures.keyFor("sender");
  const { senderPublicKeyArmored: unseen } = await resolveMailSenderVerification({
    senderEmail: sender.email,
    internalDomain: "mime-probe-6e3bc9.solace.test",
    context: context(),
  });
  expect(
    unseen && (await openpgp.readKey({ armoredKey: unseen })).getFingerprint(),
  ).toBe(sender.fingerprint.toLowerCase());
  expect(mockDirectory).toHaveBeenCalledTimes(1);
  expect(mockWrite).not.toHaveBeenCalled();
  await resolveTrustedMailRecipient(sender.email, context());
  mockDirectory.mockClear();
  mockDirectory.mockResolvedValue({
    publicKeyArmored: fixtures.keyFor("unrelated").publicKeyArmored,
    fingerprint: "forged",
  });
  const verification = await resolveMailSenderVerification({
    senderEmail: sender.email,
    internalDomain: "mime-probe-6e3bc9.solace.test",
    context: context(),
  });
  const record = fixtures.records.find(
    (item) => item.name === "ecc-structured",
  );
  if (!record) throw new Error("Synthetic record missing");
  const result = await mockClient.decryptMessage({
    armoredMessage: fixtures.readCiphertext(record),
    senderPublicKeyArmored: verification.senderPublicKeyArmored,
    expectedVaultFingerprint: context().fingerprint,
  });
  expect(result.signatureVerificationState).toBe("verified");
  expect(mockDirectory).toHaveBeenCalledTimes(1);
  expect(verification.senderKeyTrustState).toMatchObject({
    kind: "key_changed",
    oldFingerprint: sender.fingerprint.toUpperCase(),
    newFingerprint: fixtures.keyFor("unrelated").fingerprint.toUpperCase(),
  });
  expect(mockWrite).toHaveBeenCalledTimes(1);
});
it("keeps the pin when a replacement is cancelled and conditionally commits explicit approval", async () => {
  const sender = fixtures.keyFor("sender");
  await resolveTrustedMailRecipient(sender.email, context());
  const saved = mockTrust.row;
  mockDirectory.mockResolvedValue({
    publicKeyArmored: fixtures.keyFor("unrelated").publicKeyArmored,
    fingerprint: sender.fingerprint,
  });
  let unsubscribe = mailTrustReviewBridge.subscribe(async () => "cancel");
  await expect(
    resolveTrustedMailRecipient(sender.email, context()),
  ).rejects.toMatchObject({ problem: { kind: "changed" } });
  expect(mockTrust.row).toBe(saved);
  unsubscribe();
  unsubscribe = mailTrustReviewBridge.subscribe(async (problem) => {
    expect(problem).toMatchObject({
      kind: "changed",
      oldFingerprint: sender.fingerprint.toUpperCase(),
      newFingerprint: fixtures.keyFor("unrelated").fingerprint.toUpperCase(),
    });
    return "approve";
  });
  await resolveTrustedMailRecipient(sender.email, context());
  unsubscribe();
  expect(await opened()).toMatchObject({
    pins: [
      { fingerprint: fixtures.keyFor("unrelated").fingerprint.toUpperCase() },
    ],
  });
});
it("rejects a delayed directory response after its account ends", async () => {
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
    fixtures.keyFor("sender").email,
    context(),
  );
  const rejected = expect(result).rejects.toThrow("session changed");
  await started;
  clearActiveE2eeSession();
  await mockClient.clear();
  resume?.({
    publicKeyArmored: fixtures.keyFor("sender").publicKeyArmored,
    fingerprint: "forged",
  });
  await rejected;
  expect(mockWrite).not.toHaveBeenCalled();
});
it("uses the local own-alias key without directory or trust-store writes", async () => {
  const key = await resolveTrustedMailRecipient(
    " Alias@Custom.Test ",
    context(),
  );
  expect((await openpgp.readKey({ armoredKey: key })).getFingerprint()).toBe(
    fixtures.keyFor("ecc").fingerprint.toLowerCase(),
  );
  expect(mockDirectory).not.toHaveBeenCalled();
  expect(mockWrite).not.toHaveBeenCalled();
});

function mailbox(): ActiveMailboxState {
  const key = fixtures.keyFor("ecc");
  return {
    client: new StalwartJmapClient({
      baseUrl: "https://mail.example.test",
      accessToken: "SYNTHETIC",
      fetcher: async () => {
        throw new Error("No network in synthetic crypto tests");
      },
    }),
    session: {
      accounts: {},
      primaryAccounts: {},
      apiUrl: "https://mail.example.test/jmap/",
    },
    mailboxes: [],
    identities: [],
    pickerIdentities: [],
    messages: [],
    hasMore: false,
    selectedMailboxId: null,
    email: key.email,
    accountEncryptedAtRest: true,
    mailServerPolicy: resolveMailServerPolicy({}),
    storedVault: {
      vaultVersion: 1,
      encryptedVaultB64: "synthetic",
      kdf: "argon2id",
      kdfParams: {
        saltB64: "synthetic",
        memoryKiB: 8,
        iterations: 1,
        parallelism: 1,
      },
    },
    unlockedVault: {
      userId: "synthetic-user",
      email: key.email,
      publicKeyArmored: key.publicKeyArmored,
      publicKeyFingerprint: key.fingerprint,
      encryptedPrivateKeyArmored: key.privateKeyArmored,
      kdf: "argon2id",
      kdfParams: {
        saltB64: "SYNTHETIC",
        memoryKiB: 8192,
        iterations: 1,
        parallelism: 1,
      },
      vaultVersion: 1,
      createdAt: "2026-11-10T00:00:00.000Z",
    },
  };
}
it("the production web sealer commits continuity before real anonymous encryption starts", async () => {
  const own = mailbox();
  const [writer, recipient] = await Promise.all(
    [fixtures.keyFor("ecc").email, fixtures.keyFor("sender").email].map(
      (email) =>
        mockClient.generateKeyPair({
          name: "Synthetic current mail",
          email,
          privateKeyPassphrase: "SYNTHETIC",
        }),
    ),
  );
  if (!writer || !recipient) throw new Error("Current mail fixtures missing");
  await mockClient.loadVault({
    ownerUserId: "synthetic-user",
    publicKeyArmored: writer.publicKeyArmored,
    privateKeyArmored: writer.privateKeyArmored,
    privateKeyPassphrase: "SYNTHETIC",
    ownAddresses: [own.email],
  });
  own.storedVault = { ...own.storedVault, vaultVersion: 3 };
  own.unlockedVault = {
    ...own.unlockedVault,
    vaultVersion: 3,
    publicKeyArmored: writer.publicKeyArmored,
    publicKeyFingerprint: writer.fingerprint,
    encryptedPrivateKeyArmored: writer.privateKeyArmored,
  };
  mockDirectory.mockResolvedValue({
    publicKeyArmored: recipient.publicKeyArmored,
    fingerprint: recipient.fingerprint,
  });
  const original = mockClient.encryptForRecipients.bind(mockClient);
  const encrypt = jest
    .spyOn(mockClient, "encryptForRecipients")
    .mockImplementation(async (input) => {
      expect(mockWrite).toHaveBeenCalledTimes(1);
      expect(mockTrust.row?.startsWith("mt1.")).toBe(true);
      return original(input);
    });
  const result = await resolveOutgoingMessageBody({
    activeMailbox: own,
    recipients: [fixtures.keyFor("sender").email],
    plaintext: "SYNTHETIC pipeline body",
    internalDomain: "mime-probe-6e3bc9.solace.test",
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
    decryptionKeys: await openpgp.decryptKey({
      privateKey: await openpgp.readPrivateKey({
        armoredKey: recipient.privateKeyArmored,
      }),
      passphrase: "SYNTHETIC",
    }),
    verificationKeys: await openpgp.readKey({
      armoredKey: writer.publicKeyArmored,
    }),
  });
  expect(String(opened.data)).toContain("SYNTHETIC pipeline body");
  await expect(opened.signatures[0]?.verified).resolves.toBe(true);
});
it("a cancelled replacement never reaches production web encryption or plaintext attachment upload", async () => {
  const own = mailbox();
  await resolveTrustedMailRecipient(fixtures.keyFor("sender").email, context());
  mockDirectory.mockResolvedValue({
    publicKeyArmored: fixtures.keyFor("unrelated").publicKeyArmored,
    fingerprint: "forged",
  });
  const unsubscribe = mailTrustReviewBridge.subscribe(async () => "cancel");
  const encrypt = jest.spyOn(mockClient, "encryptForRecipients");
  const upload = jest.spyOn(own.client, "uploadTextBlob");
  await expect(
    resolveOutgoingMessageBody({
      activeMailbox: own,
      recipients: [fixtures.keyFor("sender").email],
      plaintext: "SYNTHETIC",
      internalDomain: "mime-probe-6e3bc9.solace.test",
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
});
it("never treats a recipient whose key this device saved as outside Solace", async () => {
  const own = mailbox();
  const pinned = fixtures.keyFor("sender").email;
  await resolveTrustedMailRecipient(pinned, context());
  const encrypt = jest.spyOn(mockClient, "encryptForRecipients");
  const upload = jest.spyOn(own.client, "uploadTextBlob");
  await expect(
    resolveOutgoingMessageBody({
      activeMailbox: own,
      recipients: ["outside@example.test", pinned.toUpperCase()],
      plaintext: "SYNTHETIC",
      internalDomain: "solace.test",
    }),
  ).rejects.toThrow("Someone on this message has a saved encryption key");
  expect(encrypt).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});

it("a forged current directory signature cannot verify against a retained web pin", async () => {
  const sender = fixtures.keyFor("sender");
  await resolveTrustedMailRecipient(sender.email, context());
  mockDirectory.mockResolvedValue({
    publicKeyArmored: fixtures.keyFor("unrelated").publicKeyArmored,
    fingerprint: sender.fingerprint,
  });
  const verification = await resolveMailSenderVerification({
    senderEmail: sender.email,
    internalDomain: "mime-probe-6e3bc9.solace.test",
    context: context(),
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
  const decrypted = await mockClient.decryptMessage({
    armoredMessage,
    senderPublicKeyArmored: verification.senderPublicKeyArmored,
  });
  expect(decrypted.signatureVerificationState).toBe("failed");
  expect(verification.senderKeyTrustState?.kind).toBe("key_changed");
  expect(mockWrite).toHaveBeenCalledTimes(1);
});

it("refuses real encrypted oversized MIME headers through the compose reader without returning raw content", async () => {
  const own = mailbox();
  const sender = fixtures.keyFor("sender");
  await resolveTrustedMailRecipient(sender.email, context());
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
  jest.spyOn(own.client, "getBlobAsText").mockResolvedValue(armored);
  const record = fixtures.records.find(
    (item) => item.name === "ecc-structured",
  );
  if (!record) throw new Error("Synthetic record missing");
  const read = decryptMessageForCompose({
    client: own.client,
    session: own.session,
    message: {
      id: "synthetic-overlimit",
      from: [{ email: sender.email }],
      bodyStructure: record.message.bodyStructure,
    },
    config: {
      defaultDomain: "mime-probe-6e3bc9.solace.test",
      discoveryBaseUrl: "https://mail.example.test",
      signupEnabled: true,
      oauth: { mailTokenEndpoint: "/synthetic" },
    },
  });
  await expect(read).rejects.toBeInstanceOf(Error);
  const error = await read.catch((value: unknown) => value);
  expect(getMailReadLimitNotice(error)).toBe(
    "This message is too large or complex to open here.",
  );
});

it("distinguishes current and previous signatures across a certified rotation without replacing the sending pin", async () => {
  const sender = fixtures.keyFor("sender");
  await resolveTrustedMailRecipient(sender.email, context());
  const savedPinCiphertext = mockTrust.row;
  mockWrite.mockClear();

  const senderOldPrivate = await openpgp.readPrivateKey({
    armoredKey: sender.privateKeyArmored,
  });
  const rotatedRaw = await openpgp.generateKey({
    type: "ecc",
    curve: "curve25519Legacy",
    userIDs: [{ email: sender.email }],
    format: "object",
  });
  const certifiedPublic = await rotatedRaw.publicKey.signAllUsers([
    senderOldPrivate,
  ]);
  mockDirectory.mockResolvedValue({
    publicKeyArmored: certifiedPublic.armor(),
    fingerprint: certifiedPublic.getFingerprint().toUpperCase(),
  });

  const verification = await resolveMailSenderVerification({
    senderEmail: sender.email,
    internalDomain: "mime-probe-6e3bc9.solace.test",
    context: context(),
  });
  expect(verification.senderKeyTrustState).toEqual({ kind: "pinned" });
  expect(mockTrust.row).toBe(savedPinCiphertext);
  expect(mockWrite).not.toHaveBeenCalled();

  const record = fixtures.records.find(
    (item) => item.name === "ecc-structured",
  );
  if (!record) throw new Error("Synthetic record missing");
  const historical = await mockClient.decryptMessage({
    armoredMessage: fixtures.readCiphertext(record),
    senderPublicKeyArmored: verification.senderPublicKeyArmored,
    expectedVaultFingerprint: context().fingerprint,
  });
  expect(historical.signatureVerificationState).toBe("verified_previous");
  expect(historical.plaintext).toBe(fixtures.expected.text);
  const historicalNotice = getMailSecurityNotice({
    messageState: "pgp_mime",
    accountEncryptedAtRest: true,
    readState: "decrypted",
    signatureVerificationState: historical.signatureVerificationState,
    senderKeyTrustState: verification.senderKeyTrustState,
  });
  expect(historicalNotice.label).toBe(
    "PGP encrypted: signature matches previous saved key",
  );
  expect(historicalNotice.description).toContain(
    "does not prove this message was sent before key rotation",
  );

  const freshCiphertext = await openpgp.encrypt({
    message: await openpgp.createMessage({ text: "Fresh rotated mail" }),
    encryptionKeys: await openpgp.readKey({
      armoredKey: fixtures.keyFor("ecc").publicKeyArmored,
    }),
    signingKeys: rotatedRaw.privateKey,
    format: "armored",
  });
  const fresh = await mockClient.decryptMessage({
    armoredMessage: freshCiphertext,
    senderPublicKeyArmored: verification.senderPublicKeyArmored,
    expectedVaultFingerprint: context().fingerprint,
  });
  expect(fresh.signatureVerificationState).toBe("verified");
  const freshNotice = getMailSecurityNotice({
    messageState: "pgp_mime",
    accountEncryptedAtRest: true,
    readState: "decrypted",
    signatureVerificationState: fresh.signatureVerificationState,
    senderKeyTrustState: verification.senderKeyTrustState,
  });
  expect(freshNotice.label).toBe("PGP encrypted: signature matches saved key");
  expect(mockTrust.row).toBe(savedPinCiphertext);
  expect(mockWrite).not.toHaveBeenCalled();
});

it("offers the attachment on old stored mail when migrating key history fails, then saves after recovery", async () => {
  const { externalSignedMail } = await import("../../../../packages/calendar-core/test-fixtures/external-signed-mail");
  const { email, fingerprint, older, later } = await externalSignedMail();
  const session = getActiveE2eeSession();
  if (!session) throw new Error("Missing session");
  mockTrust.row = "mt1." + JSON.stringify(await encryptJsonPayload(
    session.accountKey, { version: 1, revision: 1, pins: [] }, "mail-trust:v1:" + session.userId,
  ));
  const previous = mockTrust.row;
  const resolve = () => resolveMailSenderVerification({ senderEmail: email, context: context(), internalDomain: "solace.test" });
  const verification = await resolve();
  const armoredMessage = await openpgp.encrypt({
    message: await openpgp.createMessage({ text: older }),
    encryptionKeys: await openpgp.readKey({ armoredKey: context().publicKeyArmored }),
  });
  const decrypted = await mockClient.decryptMessage({ armoredMessage, senderEmail: email });
  expect(decrypted.attachments?.[0]?.filename).toBe("publickey - sender - 0123");
  const { reviewSigner, senderKeyTrustState } = resolveMailSignerReview(verification, decrypted.attachedSenderKey);
  const notice = getMailSecurityNotice({
    messageState: "pgp_mime", accountEncryptedAtRest: true, readState: "decrypted",
    signatureVerificationState: decrypted.signatureVerificationState, senderKeyTrustState,
  });
  expect(notice.label).not.toContain("history unavailable");
  expect(decrypted.signatureVerificationState).toBe("not_signed");
  expect(mockTrust.row).toBe(previous);
  expect(mockWrite).not.toHaveBeenCalled();
  const stop = mailTrustReviewBridge.subscribe(async (problem) => {
    expect(problem).toMatchObject({ kind: "trust_signer", email, newFingerprint: fingerprint });
    return "approve";
  });
  try {
    mockWrite.mockRejectedValueOnce({ statusCode: 400, message: "private response" });
    expect(await reviewSigner?.().catch(mailSignerReviewError)).toBe("The mail server rejected the key update. The key was not saved.");
    expect(mockTrust.row).toBe(previous);
    expect(mockTrust.records.size).toBe(0);
    expect(await reviewSigner?.()).toBe(true);
  } finally {
    stop();
  }
  const known = await resolve();
  const signedAtRest = await openpgp.encrypt({
    message: await openpgp.createMessage({ text: later }),
    encryptionKeys: await openpgp.readKey({ armoredKey: context().publicKeyArmored }),
  });
  const checked = await mockClient.decryptMessage({
    armoredMessage: signedAtRest, senderEmail: email, senderPublicKeyArmored: known.senderPublicKeyArmored,
  });
  expect(getMailSignatureNotice({
    readState: "decrypted", signatureVerificationState: checked.signatureVerificationState,
    senderKeyTrustState: known.senderKeyTrustState,
  })).toMatchObject({ confirmed: true, caption: "PGP verified" });
});

it("checks a signature inside encryption against the attached public key before offering it", async () => {
  const { externalSignedMail } = await import("../../../../packages/calendar-core/test-fixtures/external-signed-mail");
  const { email, fingerprint, privateKey, older } = await externalSignedMail();
  const other = await externalSignedMail();
  const encrypt = async (signingKeys: openpgp.PrivateKey) => openpgp.encrypt({
    message: await openpgp.createMessage({ text: older }), signingKeys,
    encryptionKeys: await openpgp.readKey({ armoredKey: context().publicKeyArmored }),
  });
  const result = await mockClient.decryptMessage({ armoredMessage: await encrypt(privateKey), senderEmail: email });
  expect(result.signatureVerificationState).toBe("attached_key");
  expect(result.attachedSenderKey?.fingerprint).toBe(fingerprint);
  expect(result.hasVerifiedSignature).toBe(false);
  const mismatch = await mockClient.decryptMessage({ armoredMessage: await encrypt(other.privateKey), senderEmail: email });
  expect(mismatch.attachedSenderKey).toBeUndefined();
  expect(mismatch.hasVerifiedSignature).toBe(false);
  expect(mockWrite).not.toHaveBeenCalled();
});

it("reviews a signed outside message in the worker and verifies subsequent mail without another attachment", async () => {
  const { externalSignedMail } = await import("../../../../packages/calendar-core/test-fixtures/external-signed-mail");
  const { email, fingerprint, initial, later } = await externalSignedMail();
  const resolve = () => resolveMailSenderVerification({ senderEmail: email, context: context(), internalDomain: "solace.test" });
  mockRead.mockRejectedValueOnce({ statusCode: 503 });
  const original = await resolve();
  const armoredMessage = await openpgp.encrypt({
    message: await openpgp.createMessage({ text: initial }),
    encryptionKeys: await openpgp.readKey({ armoredKey: context().publicKeyArmored }),
  });
  const checked = await mockClient.decryptMessage({ armoredMessage, senderEmail: email });
  expect(checked.html).toContain("<p>Hi</p>");
  expect(checked.signatureVerificationState).toBe("attached_key");
  expect(checked.attachedSenderKey?.fingerprint).toBe(fingerprint);
  expect(mockWrite).not.toHaveBeenCalled();
  if (!checked.attachedSenderKey || !original.reviewAttachedKey) throw new Error("Missing key review");
  const stop = mailTrustReviewBridge.subscribe(async (problem) => {
    expect(problem).toMatchObject({ kind: "trust_signer", email, newFingerprint: fingerprint });
    return "approve";
  });
  try {
    expect(await original.reviewAttachedKey(checked.attachedSenderKey)).toBe(true);
  } finally {
    stop();
  }
  expect(mockWrite).toHaveBeenCalledTimes(1);
  expect(mockTrust.row).not.toContain(email);
  expect(mockTrust.records.size).toBe(1);
  const [saved] = mockTrust.records.entries();
  if (!saved) throw new Error("No record was saved");
  const [recordId, encrypted] = saved;
  expect(encrypted).not.toContain(email);
  expect(encrypted).not.toContain(fingerprint);
  expect(encrypted).not.toContain("BEGIN PGP PUBLIC KEY BLOCK");
  const known = await resolve();
  expect(mockFetchRecord).toHaveBeenCalledWith(
    "/api/mail/trust/record", expect.objectContaining({ body: { recordId }, retries: 0 }),
  );
  expect(known.senderKeyTrustState).toEqual({ kind: "pinned" });
  for (const rawMime of [initial, later]) {
    const result = await mockClient.decryptMessage({ rawMime, senderEmail: email, senderPublicKeyArmored: known.senderPublicKeyArmored });
    expect(result.signatureVerificationState).toBe("verified");
    expect(result.attachedSenderKey).toBeUndefined();
  }
  expect(mockDirectory).not.toHaveBeenCalled();
});

it("moves the saved keys to the current account key once, and asks nothing for an account that never replaced its key", async () => {
  await resolveTrustedMailRecipient(fixtures.keyFor("sender").email, context());
  const before = await opened();
  await resealSavedMailKeys(queries);
  expect(mockCount).not.toHaveBeenCalled();

  const session = getActiveE2eeSession();
  if (!session) throw new Error("Synthetic session missing");
  setActiveE2eeSession({
    ...session,
    accountKey: await accountWithHistory({ generateAccountKey }, session.accountKey),
  });
  // The review dialog, which holds the query client, mounts only after the mailbox opened.
  configureMailTrustQueryClient(queries)();
  await resealSavedMailKeys(queries);
  expect(parseEncryptedJsonPayload(mockTrust.row?.slice(4) ?? "")?.version).toBe(2);
  expect(await opened()).toMatchObject({
    pins: (before as { pins: { email: string; fingerprint: string }[] }).pins.map(
      ({ email, fingerprint }) => ({ email, fingerprint }),
    ),
  });
});
