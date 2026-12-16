import { beforeEach, expect, it, jest } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as openpgp from "openpgp";
import { activateSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import { resolveMailServerPolicy } from "@workspace/calendar-core";
import * as z from "@workspace/calendar-core/zod";
import {
  clearVaultCache,
  decryptMailMessage,
  ensureVaultLoaded,
} from "./mail-crypto";
import type { UserKeyVault } from "./native-vault-crypto";
import type { MailRuntime } from "./mail-runtime";
import { StalwartJmapClient } from "./jmap-client";
import { loadStalwart110MailFixtures } from "../../../../../packages/calendar-core/test-fixtures/stalwart-1.1.0-mail/fixture-loader";

const fixtureDir = join(
  __dirname,
  "../../../../../packages/calendar-core/test-fixtures/stalwart-1.1.0-pq",
);
const fixture = z
  .object({
    syntheticOnly: z.literal(true),
    fingerprint: z.string(),
    expected: z.object({
      text: z.string(),
      html: z.string(),
      attachmentName: z.string(),
      attachmentText: z.string(),
    }),
    publicKeyArmored: z.string(),
    privateKeyArmored: z.string(),
  })
  .parse(JSON.parse(readFileSync(join(fixtureDir, "key.json"), "utf8")));
const delivery = readFileSync(join(fixtureDir, "delivery.eml"), "utf8");
const pqMessage =
  /-----BEGIN PGP MESSAGE-----[\s\S]+?-----END PGP MESSAGE-----/.exec(
    delivery,
  )?.[0] ?? "";
const legacyCorpus = loadStalwart110MailFixtures();
let mockVault: UserKeyVault | null = null;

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
jest.mock("@workspace/native-core/lib/api", () => ({
  mailApiService: {
    getAccountVaultBackup: async () => ({
      email: "fixture@solace.test",
      vaultVersion: 2,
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
  loadCachedPrivateKey: async () => "",
  saveCachedPrivateKey: async () => undefined,
}));

const runtime: MailRuntime = {
  config: {
    defaultDomain: "solace.test",
    discoveryBaseUrl: "https://mail.example.test",
    signupEnabled: true,
    oauth: { mailTokenEndpoint: "/synthetic-mail-token" },
  },
  client: new StalwartJmapClient({
    baseUrl: "https://mail.example.test",
    accessToken: "SYNTHETIC-NOT-A-TOKEN",
    fetcher: async () => {
      throw new Error("These tests never use network transport");
    },
  }),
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

beforeEach(() => {
  activateSessionData("synthetic-user");
  clearVaultCache();
});

it("reads Stalwart 1.1.0 mail sealed to the post-quantum key and older mail through the vault's key history", async () => {
  const legacy = legacyCorpus.keyFor("ecc");
  const legacyProtected = await openpgp.encryptKey({
    privateKey: await openpgp.readPrivateKey({
      armoredKey: legacy.privateKeyArmored,
    }),
    passphrase: "SYNTHETIC-secret",
  });
  mockVault = {
    userId: "synthetic-user",
    email: "pq-canary@solace.test",
    publicKeyArmored: fixture.publicKeyArmored,
    publicKeyFingerprint: fixture.fingerprint,
    encryptedPrivateKeyArmored: fixture.privateKeyArmored,
    kdf: "argon2id",
    kdfParams: {
      saltB64: "synthetic-salt",
      memoryKiB: 8192,
      iterations: 1,
      parallelism: 1,
    },
    vaultVersion: 2,
    createdAt: "2026-11-30T12:00:00.000Z",
    previousKeys: [
      {
        publicKeyFingerprint: legacy.fingerprint.toUpperCase(),
        privateKeyArmored: legacyProtected.armor(),
      },
    ],
  };
  await ensureVaultLoaded(runtime);

  const current = await decryptMailMessage(runtime, "pq-delivery", pqMessage);
  expect(current.plaintext).toBe(fixture.expected.text);
  expect(current.html).toBe(fixture.expected.html);
  const attachment = current.attachments?.[0];
  if (!attachment?.content || typeof attachment.content === "string")
    throw new Error("Synthetic attachment bytes missing");
  expect(attachment.name).toBe(fixture.expected.attachmentName);
  expect(new TextDecoder().decode(new Uint8Array(attachment.content))).toBe(
    fixture.expected.attachmentText,
  );

  const record = legacyCorpus.records.find(
    (candidate) => candidate.name === "ecc-inbound",
  );
  if (!record) throw new Error("Legacy inbound fixture missing");
  const older = await decryptMailMessage(
    runtime,
    "legacy-delivery",
    legacyCorpus.readCiphertext(record),
  );
  expect(older.plaintext).toBe(legacyCorpus.expected.text);
});
