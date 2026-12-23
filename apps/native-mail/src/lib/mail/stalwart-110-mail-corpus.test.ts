import { generatePostQuantumMailKey } from "@workspace/calendar-core/mail-key-rotation";
import {
  afterAll,
  afterEach,
  beforeEach,
  expect,
  it,
  jest,
} from "@jest/globals";
import { activateSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import {
  clearVaultCache,
  decryptMailMessage,
  decryptPgpMimeMessage,
  ensureVaultLoaded,
  readKeyUse,
} from "./mail-crypto";
import type { UserKeyVault } from "./native-vault-crypto";
import type { MailRuntime } from "./mail-runtime";
import {
  decryptEncryptedMessage,
  resolveSenderVerification,
  clearSenderKeyCache,
} from "./mail-sender-key";
import { StalwartJmapClient } from "./jmap-client";
import {
  resolveMailServerPolicy,
  signOutgoingMailContent,
} from "@workspace/calendar-core";
import * as openpgp from "openpgp";
import { createMailSealer } from "./outgoing-message-crypto";
import { loadStalwart110MailFixtures } from "../../../../../packages/calendar-core/test-fixtures/stalwart-1.1.0-mail/fixture-loader";

const fixtures = loadStalwart110MailFixtures();
const mockNetwork = jest
  .spyOn(globalThis, "fetch")
  .mockRejectedValue(
    new Error("Mail corpus fixtures must never reach the network."),
  );
let mockVault: UserKeyVault | null = null;
let mockCachedPrivateKey = "";
let mockCiphertext = "";
const mockRecipientLookup =
  jest.fn<() => Promise<{ publicKeyArmored: string }>>();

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
}));
// Key continuity is covered by mail-trust.test.ts; here the directory key is the saved key.
jest.mock("./mail-trust", () => ({
  inspectExternalMailSender: async () => ({ senderKeyTrustState: { kind: "not_applicable" } }),
  inspectPinnedMailSender: async (
    _email: string,
    lookup: () => Promise<string>,
  ) => ({
    senderPublicKeyArmored: await lookup().catch(() => undefined),
    senderKeyTrustState: { kind: "pinned" },
  }),
  resolveTrustedMailRecipient: async (_runtime: unknown, email: string) =>
    (
      await jest
        .requireMock<typeof import("@workspace/native-core/lib/api")>(
          "@workspace/native-core/lib/api",
        )
        .mailApiService.getRecipientKey(email)
    ).publicKeyArmored,
  hasSavedMailKey: async () => false,
}));
jest.mock("@workspace/native-core/lib/api", () => ({
  mailApiService: {
    getRecipientKey: () => mockRecipientLookup(),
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
jest.mock("./vault-secret", () => ({
  unwrapVaultSecret: async () => "SYNTHETIC-secret",
}));
jest.mock("./native-vault-crypto", () => ({
  unlockEncryptedMailVault: async () => {
    if (!mockVault) throw new Error("Synthetic vault not selected");
    return mockVault;
  },
  createEncryptedMailVault: jest.fn(),
}));
jest.mock("./mail-password-cache", () => ({
  loadCachedPrivateKey: async () => mockCachedPrivateKey,
  saveCachedPrivateKey: jest.fn(async () => undefined),
}));

const client = new StalwartJmapClient({
  baseUrl: "https://mail.example.test",
  accessToken: "SYNTHETIC-NOT-A-TOKEN",
  fetcher: async () => {
    throw new Error("Corpus tests never use network transport");
  },
});
jest
  .spyOn(client, "getBlobAsText")
  .mockImplementation(async () => mockCiphertext);
const runtime: MailRuntime = {
  config: {
    defaultDomain: "solace.test",
    discoveryBaseUrl: "https://mail.example.test",
    signupEnabled: true,
    oauth: { mailTokenEndpoint: "/synthetic-mail-token" },
  },
  client,
  session: {
    accounts: {},
    primaryAccounts: {},
    apiUrl: "https://mail.example.test/jmap/",
  },
  accountId: "synthetic-account",
  mailboxes: [],
  identities: [],
  pickerIdentities: [],
  encryptedAtRest: true,
  mailServerPolicy: resolveMailServerPolicy({}),
};

async function loadKey(name: string, previous: string[] = []) {
  clearVaultCache();
  const key = fixtures.keyFor(name);
  mockVault = {
    userId: "synthetic-user",
    email: key.email,
    publicKeyArmored: key.publicKeyArmored,
    publicKeyFingerprint: key.fingerprint,
    encryptedPrivateKeyArmored: key.privateKeyArmored,
    previousKeys: await Promise.all(
      previous.map(async (earlier) => ({
        publicKeyFingerprint: fixtures.keyFor(earlier).fingerprint,
        privateKeyArmored: (
          await openpgp.encryptKey({
            privateKey: await openpgp.readPrivateKey({
              armoredKey: fixtures.keyFor(earlier).privateKeyArmored,
            }),
            passphrase: "SYNTHETIC-secret",
          })
        ).armor(),
      })),
    ),
    kdf: "argon2id",
    kdfParams: {
      saltB64: "synthetic-salt",
      memoryKiB: 8192,
      iterations: 1,
      parallelism: 1,
    },
    vaultVersion: 1,
    createdAt: "2026-11-10T00:00:00.000Z",
  };
  mockCachedPrivateKey = key.privateKeyArmored;
  await ensureVaultLoaded();
}

beforeEach(() => {
  activateSessionData("synthetic-user");
  clearVaultCache();
});

afterEach(() => {
  expect(mockNetwork).not.toHaveBeenCalled();
});

afterAll(() => {
  mockNetwork.mockRestore();
});

it.each(fixtures.records)(
  "opens target-produced mail through actual native decrypt/MIME code: $name",
  async (record) => {
    await loadKey(record.owner);
    mockCiphertext = fixtures.readCiphertext(record);
    const senderKey = fixtures.keyFor("sender").publicKeyArmored;
    const result = record.topContentType.startsWith("multipart/encrypted")
      ? await decryptPgpMimeMessage(
          runtime,
          record.message.id,
          record.message.bodyStructure,
          senderKey,
        )
      : await decryptMailMessage(
          record.message.id,
          mockCiphertext,
          senderKey,
        );
    expect(result.signatureVerificationState).toBe(record.expectedSignature);
    expect(result.signatureVerificationLayers).toHaveLength(
      record.expectedLayers,
    );
    if (record.name === "ecc-structured") {
      expect(result.signatureVerificationLayers).toEqual([
        "not_signed",
        "verified",
      ]);
    }
    if (!record.usable) {
      expect(result.plaintext).not.toBe(fixtures.expected.text);
      expect(result.html).toBeNull();
      expect(result.attachments).toHaveLength(2);
      return;
    }
    expect(result.plaintext).toBe(fixtures.expected.text);
    expect(result.html).toBe(fixtures.expected.html);
    const attachment = result.attachments?.[0];
    if (!attachment?.content || typeof attachment.content === "string")
      throw new Error("Synthetic attachment bytes missing");
    expect(attachment.name).toBe("synthetic-notes.txt");
    expect(new TextDecoder().decode(new Uint8Array(attachment.content))).toBe(
      fixtures.expected.attachmentText,
    );
  },
);

it("only exposes attachments after a resumed encrypted message authenticates", async () => {
  const record = fixtures.records.find((row) => row.name === "ecc-inbound");
  if (!record) throw new Error("Inbound fixture missing");
  await loadKey("ecc");
  const original = fixtures.readCiphertext(record);
  const open = async (ciphertext: string) => {
    const bytes = new TextEncoder().encode(ciphertext);
    const cut = Math.floor(bytes.length / 2);
    const resumed = new StalwartJmapClient({
      baseUrl: "https://mail.example.test",
      accessToken: "example",
      fetcher: async (_, init) => {
        const headers = new Headers(init?.headers);
        const start = headers.has("If-Range") ? cut : 0;
        if (start) expect(headers.get("Range")).toBe(`bytes=${cut}-${bytes.length - 1}`);
        return new Response(start ? bytes.slice(cut) : bytes.slice(0, cut), {
          status: 206,
          headers: {
            ETag: '"stable"',
            "Content-Range": `bytes ${start}-${bytes.length - 1}/${bytes.length}`,
          },
        });
      },
    });
    return decryptPgpMimeMessage({
      ...runtime,
      client: resumed,
      session: {
        ...runtime.session,
        downloadUrl: "https://mail.example.test/jmap/download/{accountId}/{blobId}/{name}",
        primaryAccounts: { "urn:ietf:params:jmap:mail": runtime.accountId },
      },
    }, record.message.id, record.message.bodyStructure);
  };
  const result = await open(original);
  expect(result.attachments?.[0]?.name).toBe("synthetic-notes.txt");
  const altered = original.replace(/[A-Za-z0-9+/]{60}/, (line) =>
    `${line[0] === "A" ? "B" : "A"}${line.slice(1)}`);
  await expect(open(altered)).rejects.toThrow();
});

it("rejects unrelated keys and corrupted target packets in the actual native decryptor", async () => {
  const record = fixtures.records.find(
    (candidate) => candidate.name === "ecc-inbound",
  );
  if (!record) throw new Error("Inbound fixture missing");
  mockCiphertext = fixtures.readCiphertext(record);
  await loadKey("unrelated");
  await expect(
    decryptPgpMimeMessage(
      runtime,
      record.message.id,
      record.message.bodyStructure,
    ),
  ).rejects.toThrow();
  await loadKey("ecc");
  mockCiphertext = mockCiphertext.replace(
    /[A-Za-z0-9+/]{60}/,
    (line) => `${line[0] === "A" ? "B" : "A"}${line.slice(1)}`,
  );
  await expect(
    decryptPgpMimeMessage(
      runtime,
      record.message.id,
      record.message.bodyStructure,
    ),
  ).rejects.toThrow();
});

it("keeps old encrypted mail readable and distinguishes current, previous, revoked and invalid signing keys in the native decryptor", async () => {
  const record = fixtures.records.find(
    (candidate) => candidate.name === "ecc-structured",
  );
  if (!record) throw new Error("Synthetic encrypted fixture missing");
  await loadKey(record.owner);
  const sender = fixtures.keyFor("sender");
  const current = await openpgp.generateKey({
    type: "ecc",
    curve: "curve25519Legacy",
    userIDs: [{ email: sender.email }],
    format: "object",
  });
  const history = `${current.publicKey.armor()}\n${sender.publicKeyArmored}`;
  mockCiphertext = fixtures.readCiphertext(record);
  const historical = await decryptPgpMimeMessage(
    runtime,
    record.message.id,
    record.message.bodyStructure,
    history,
  );
  expect(historical).toMatchObject({
    signatureVerificationState: "verified_previous",
    hasVerifiedSignature: true,
    plaintext: fixtures.expected.text,
  });
  expect(historical.attachments).toHaveLength(1);
  const fresh = await openpgp.encrypt({
    message: await openpgp.createMessage({
      text: "Current synthetic signed mail",
    }),
    encryptionKeys: await openpgp.readKey({
      armoredKey: fixtures.keyFor(record.owner).publicKeyArmored,
    }),
    signingKeys: current.privateKey,
  });
  expect(
    await decryptMailMessage("current-synthetic", fresh, history),
  ).toMatchObject({
    signatureVerificationState: "verified",
    hasVerifiedSignature: true,
  });
  const previous = await openpgp.readPrivateKey({
    armoredKey: sender.privateKeyArmored,
  });
  const revoked = (await previous.revoke()).toPublic().armor();
  for (const keys of [
    `${current.publicKey.armor()}\n${revoked}`,
    current.publicKey.armor(),
  ]) {
    expect(
      await decryptPgpMimeMessage(
        runtime,
        record.message.id,
        record.message.bodyStructure,
        keys,
      ),
    ).toMatchObject({
      signatureVerificationState: "failed",
      hasVerifiedSignature: false,
      plaintext: fixtures.expected.text,
    });
  }
});

it("verifies own rotated mail with earlier vault keys as verified_previous without lending them to another sender", async () => {
  clearVaultCache();
  clearSenderKeyCache();
  const sender = fixtures.keyFor("sender");
  const rotated = await openpgp.generateKey({
    type: "ecc",
    curve: "curve25519Legacy",
    userIDs: [{ email: sender.email }],
    passphrase: "SYNTHETIC-secret",
    format: "object",
  });
  const encryptedPrevious = await openpgp.encryptKey({
    privateKey: await openpgp.readPrivateKey({
      armoredKey: sender.privateKeyArmored,
    }),
    passphrase: "SYNTHETIC-secret",
  });
  mockVault = {
    userId: "synthetic-user",
    email: sender.email,
    publicKeyArmored: rotated.publicKey.armor(),
    publicKeyFingerprint: rotated.publicKey.getFingerprint().toUpperCase(),
    encryptedPrivateKeyArmored: rotated.privateKey.armor(),
    previousKeys: [
      {
        publicKeyFingerprint: sender.fingerprint.toUpperCase(),
        privateKeyArmored: encryptedPrevious.armor(),
      },
    ],
    kdf: "argon2id",
    kdfParams: {
      saltB64: "synthetic-salt",
      memoryKiB: 8192,
      iterations: 1,
      parallelism: 1,
    },
    vaultVersion: 1,
    createdAt: "2026-11-10T00:00:00.000Z",
  };
  mockCachedPrivateKey = "";
  const ownRuntime: MailRuntime = {
    ...runtime,
    session: { ...runtime.session, username: sender.email },
    config: {
      ...runtime.config,
      defaultDomain: "mime-probe-6e3bc9.solace.test",
    },
  };
  await ensureVaultLoaded();
  mockRecipientLookup
    .mockReset()
    .mockResolvedValue({ publicKeyArmored: rotated.publicKey.armor() });
  const record = fixtures.records.find(
    (candidate) => candidate.name === "sender-structured",
  );
  if (!record) throw new Error("Own-message fixture missing");
  mockCiphertext = fixtures.readCiphertext(record);

  const historical = await decryptEncryptedMessage(ownRuntime, {
    ...record.message,
    from: [{ email: sender.email }],
  });
  expect(historical).toMatchObject({
    signatureVerificationState: "verified_previous",
    hasVerifiedSignature: true,
    senderKeyTrustState: { kind: "self" },
    plaintext: fixtures.expected.text,
  });
  expect(mockRecipientLookup).not.toHaveBeenCalled();

  const currentSigned = await openpgp.encrypt({
    message: await openpgp.createMessage({ text: "Current own signed mail" }),
    encryptionKeys: rotated.publicKey,
    signingKeys: await openpgp.decryptKey({
      privateKey: rotated.privateKey,
      passphrase: "SYNTHETIC-secret",
    }),
    format: "armored",
  });
  const fresh = await decryptEncryptedMessage(ownRuntime, {
    id: "own-current-inline",
    from: [{ email: sender.email }],
    bodyValues: { text: { value: currentSigned } },
    textBody: [{ partId: "text" }],
  });
  expect(fresh).toMatchObject({
    signatureVerificationState: "verified",
    hasVerifiedSignature: true,
    senderKeyTrustState: { kind: "self" },
    plaintext: "Current own signed mail",
  });

  const borrowed = await decryptEncryptedMessage(ownRuntime, {
    ...record.message,
    from: [{ email: fixtures.keyFor("unrelated").email }],
  });
  expect(mockRecipientLookup).toHaveBeenCalledTimes(1);
  expect(borrowed.signatureVerificationState).toBe("failed");
});

it("verifies own primary and alias signatures locally despite a foreign directory key", async () => {
  await loadKey("sender");
  clearSenderKeyCache();
  mockRecipientLookup
    .mockReset()
    .mockResolvedValue({
      publicKeyArmored: fixtures.keyFor("unrelated").publicKeyArmored,
    });
  const sender = fixtures.keyFor("sender");
  const ownRuntime: MailRuntime = {
    ...runtime,
    session: { ...runtime.session, username: sender.email },
    identities: [
      { id: "synthetic-alias", email: "alias@custom.test", name: "Synthetic" },
    ],
  };
  const record = fixtures.records.find(
    (candidate) => candidate.name === "sender-structured",
  );
  if (!record) throw new Error("Own-message fixture missing");
  mockCiphertext = fixtures.readCiphertext(record);
  for (const email of [sender.email, " Alias@Custom.Test "]) {
    const { senderPublicKeyArmored: key } = await resolveSenderVerification(
      ownRuntime,
      email,
    );
    const result = await decryptPgpMimeMessage(
      ownRuntime,
      record.message.id,
      record.message.bodyStructure,
      key,
    );
    expect(result.signatureVerificationState).toBe("verified");
  }
  expect(mockRecipientLookup).not.toHaveBeenCalled();
  const foreignRuntime = {
    ...ownRuntime,
    config: {
      ...ownRuntime.config,
      defaultDomain: "mime-probe-6e3bc9.solace.test",
    },
  };
  const { senderPublicKeyArmored: foreignKey } = await resolveSenderVerification(
    foreignRuntime,
    fixtures.keyFor("unrelated").email,
  );
  expect(foreignKey).toBe(fixtures.keyFor("unrelated").publicKeyArmored);
  expect(mockRecipientLookup).toHaveBeenCalledTimes(1);
  const foreignResult = await decryptPgpMimeMessage(
    foreignRuntime,
    record.message.id,
    record.message.bodyStructure,
    foreignKey,
  );
  expect(foreignResult.signatureVerificationState).toBe("failed");
});

it("signs outside mail with the native vault key and verifies it after at-rest encryption", async () => {
  await loadKey("sender");
  const sender = fixtures.keyFor("sender");
  await expect(
    signOutgoingMailContent(
      { text: "Old writer" },
      await createMailSealer(runtime),
    ),
  ).rejects.toThrow("Signing and sending require a current mail key");
  const current = await generatePostQuantumMailKey(
    {
      userIDs: [{ name: "Synthetic current signer", email: sender.email }],
      passphrase: "SYNTHETIC-secret",
    },
    openpgp,
  );
  const privateKey = await openpgp.decryptKey({
    privateKey: await openpgp.readPrivateKey({
      armoredKey: current.privateKey,
    }),
    passphrase: "SYNTHETIC-secret",
  });
  const retired = await openpgp.encryptKey({
    privateKey: await openpgp.readPrivateKey({
      armoredKey: sender.privateKeyArmored,
    }),
    passphrase: "SYNTHETIC-secret",
  });
  if (!mockVault) throw new Error("Synthetic vault missing");
  mockVault = {
    ...mockVault,
    vaultVersion: 3,
    publicKeyArmored: current.publicKey,
    publicKeyFingerprint: privateKey.getFingerprint(),
    encryptedPrivateKeyArmored: current.privateKey,
    previousKeys: [
      {
        publicKeyFingerprint: sender.fingerprint,
        privateKeyArmored: retired.armor(),
      },
    ],
  };
  mockCachedPrivateKey = privateKey.armor();
  clearVaultCache();
  await ensureVaultLoaded();
  const entity = await signOutgoingMailContent(
    { text: "Signed body" },
    await createMailSealer(runtime),
  );
  const sealAtRest = async (plaintext: string) =>
    openpgp.encrypt({
      message: await openpgp.createMessage({ text: plaintext }),
      encryptionKeys: await openpgp.readKey({
        armoredKey: sender.publicKeyArmored,
      }),
      format: "armored",
    });
  const open = async (
    plaintext: string,
    senderKey: string | undefined,
    senderEmail: string,
  ) =>
    decryptMailMessage(
      "signed",
      await sealAtRest(plaintext),
      senderKey,
      undefined,
      senderEmail,
    );

  const verified = await open(entity, current.publicKey, sender.email);
  expect(verified.signatureVerificationState).toBe("verified");
  expect(verified.plaintext).toBe("Signed body");
  expect(
    (await open(entity, undefined, sender.email)).signatureVerificationState,
  ).toBe("attached_key");
  expect(
    (await open(entity, undefined, "someone@outside.test"))
      .signatureVerificationState,
  ).toBe("unverified");
  const tampered = entity.replace(
    "Content-Type: text/plain; charset=utf-8",
    "Content-Type: text/plain; charset=us-ascii",
  );
  expect(
    (await open(tampered, current.publicKey, sender.email))
      .signatureVerificationState,
  ).toBe("failed");
});

it("tells which vault key opens a message from its first bytes", async () => {
  const record = fixtures.records.find((candidate) => candidate.owner === "ecc");
  if (!record) throw new Error("Synthetic encrypted fixture missing");
  const start = new TextEncoder().encode(fixtures.readCiphertext(record).slice(0, 2048));
  const starts = [start, new Uint8Array(8)];
  await loadKey("ecc");
  await expect(readKeyUse(starts)).resolves.toEqual(["current", "not_encrypted"]);
  await loadKey("unrelated", ["ecc"]);
  await expect(readKeyUse(starts)).resolves.toEqual(["older", "not_encrypted"]);

  const stopped = readKeyUse([start, start, start]);
  setTimeout(clearVaultCache, 0);
  await expect(stopped).rejects.toThrow("Mail encryption session changed.");
});
