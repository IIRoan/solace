import { webcrypto } from "node:crypto";
import { createE2eeModule, parseEncryptedJsonPayload } from "@workspace/e2ee";
import type { Schema } from "@workspace/api-contracts";
import { mailVaultFixtures } from "../../../calendar-core/src/__tests__/fixtures/mail-vault-fixtures";
import { createNativeCryptoProvider } from "./native-crypto-provider";
import { setActiveE2eeSession } from "./e2ee-session";
import {
  activateSessionData,
  suspendSessionData,
} from "./session-data-lifecycle";
import { calendarApiService, mailApiService } from "./api";
import {
  migrateMailAccountInBackground,
  subscribeMailKeyMigration,
} from "./account-mail-migration";
import {
  createEncryptedMailVault,
  unlockEncryptedMailVault,
} from "./mail-vault-crypto";

// Keep real Argon2 and vault crypto while using the fixture's smaller workload for migration orchestration.
jest.mock("./mail-vault-crypto", () => {
  const actual = jest.requireActual<typeof import("./mail-vault-crypto")>(
    "./mail-vault-crypto",
  );
  return {
    ...actual,
    createEncryptedMailVault: (
      ...args: Parameters<typeof actual.createEncryptedMailVault>
    ) =>
      actual.createEncryptedMailVault(args[0], args[1], {
        ...args[2],
        memoryKiB: 8192,
        iterations: 1,
        parallelism: 1,
      }),
  };
});

jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));
jest.mock("./load-quick-crypto", () => ({ loadQuickCrypto: () => null }));
jest.mock("./api", () => ({
  calendarApiService: { getEncryptionMigrationStatus: jest.fn() },
  mailApiService: { getAccountVaultBackup: jest.fn(), rotateMailKey: jest.fn() },
}));
jest.mock("expo-crypto", () => {
  const crypto =
    jest.requireActual<typeof import("node:crypto")>("node:crypto");
  return {
    randomUUID: crypto.randomUUID,
    getRandomValues: (buffer: Uint8Array) =>
      crypto.webcrypto.getRandomValues(buffer),
    getRandomBytes: (length: number) =>
      crypto.webcrypto.getRandomValues(new Uint8Array(length)),
  };
});

const fixture = mailVaultFixtures.fixtures[0];
const pending: Schema<"EncryptionMigrationStatus"> = {
  accountKeyVersion: 2,
  mailKeyVersion: 1,
  mailRequired: true,
  migrated: false,
};
const complete = { ...pending, mailKeyVersion: 3, migrated: true };
const status = jest.mocked(calendarApiService.getEncryptionMigrationStatus);
const read = jest.mocked(mailApiService.getAccountVaultBackup);
const submit = jest.mocked(mailApiService.rotateMailKey);
let stop: () => void = () => undefined;

beforeEach(() => {
  jest.resetAllMocks();
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: webcrypto,
  });
  activateSessionData(fixture.expectedVault.userId);
});
afterEach(() => {
  stop();
  setActiveE2eeSession(null);
  suspendSessionData();
});

async function session(upgraded = true) {
  const crypto = createE2eeModule(createNativeCryptoProvider());
  const oldRoot = await crypto.generateAccountKey();
  const accountKey = upgraded
    ? await crypto.migrateAccountKey(oldRoot)
    : oldRoot;
  setActiveE2eeSession({
    userId: fixture.expectedVault.userId,
    deviceId: "synthetic-device",
    accountKey,
    blindIndexKey: await crypto.generateBlindIndexKey(),
  });
  return { crypto, accountKey, oldRoot };
}

it.each([1, 2])(
  "upgrades a v%i vault directly to v3 and resumes only its current activation",
  async (storedVersion) => {
    const targetVersion = 3;
    const { crypto, oldRoot, accountKey } = await session();
    const sealed = await createEncryptedMailVault(
      { ...fixture.expectedVault, vaultVersion: storedVersion },
      fixture.passphrase,
      { memoryKiB: 8192, iterations: 1, parallelism: 1 },
    );
    let stored: Schema<"MailVaultBackup"> = {
      ...sealed,
      email: fixture.expectedVault.email,
      vaultVersion: storedVersion,
      wrappedSecret: JSON.stringify(
        await crypto.encryptJsonPayload(
          storedVersion >= 2 ? accountKey : oldRoot,
          { secret: fixture.passphrase },
          "mail-vault-secret",
        ),
      ),
      wrapAlgorithm:
        storedVersion >= 2 ? "e2ee-account-key-v2" : "e2ee-account-key-v1",
    };
    let activated = false;
    status.mockImplementation(async () => ({
      ...(activated ? { ...complete, mailKeyVersion: targetVersion } : pending),
    }));
    read.mockImplementation(async () => stored);
    const requests: Schema<"MailKeyRotationRequest">[] = [];
    submit.mockImplementation(async (request) => {
      requests.push(request);
      stored = { ...stored, ...request };
      if (requests.length === 1)
        throw new Error("Synthetic interrupted activation");
      activated = true;
      return {
        email: stored.email,
        displayName: null,
        stalwartAccountId: "synthetic-account",
        stalwartPublicKeyId: "synthetic-key",
        fingerprint: request.fingerprint,
        encryptionAtRestEnabled: true,
      };
    });
    const listener = jest.fn();
    stop = subscribeMailKeyMigration(listener);
    const first = migrateMailAccountInBackground();
    expect(migrateMailAccountInBackground()).toBe(first);
    await expect(first).rejects.toThrow("Synthetic interrupted activation");
    expect(listener).not.toHaveBeenCalled();
    expect(activated).toBe(false);
    await migrateMailAccountInBackground();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.publicKeyArmored).toBe(requests[0]?.publicKeyArmored);
    expect(requests[1]?.expectedEncryptedVaultB64).toBe(
      requests[0]?.encryptedVaultB64,
    );
    const wrapped = parseEncryptedJsonPayload(stored.wrappedSecret);
    if (!wrapped) throw new Error("Missing sealed vault secret.");
    await expect(
      crypto.decryptJsonPayload(oldRoot, wrapped, "mail-vault-secret"),
    ).rejects.toThrow();
    const opened = await crypto.decryptJsonPayload<{ secret: string }>(
      accountKey,
      wrapped,
      "mail-vault-secret",
    );
    const vault = await unlockEncryptedMailVault(
      stored.encryptedVaultB64,
      opened.secret,
      stored.kdfParams,
    );
    expect(vault.vaultVersion).toBe(targetVersion);
    expect(vault.previousKeys).toHaveLength(1);
    expect(vault.publicKeyFingerprint).not.toBe(
      fixture.expectedVault.publicKeyFingerprint,
    );
  },
  120_000,
);

it("stops retrying when the server refuses the new key until the next launch", async () => {
  const { crypto, accountKey } = await session();
  const sealed = await createEncryptedMailVault(
    { ...fixture.expectedVault, vaultVersion: 2 },
    fixture.passphrase,
    { memoryKiB: 8192, iterations: 1, parallelism: 1 },
  );
  status.mockResolvedValue(pending);
  read.mockResolvedValue({
    ...sealed,
    email: fixture.expectedVault.email,
    vaultVersion: 2,
    wrappedSecret: JSON.stringify(
      await crypto.encryptJsonPayload(
        accountKey,
        { secret: fixture.passphrase },
        "mail-vault-secret",
      ),
    ),
    wrapAlgorithm: "e2ee-account-key-v2",
  });
  submit.mockRejectedValue({
    error: "Validation Error",
    message: "The new mailbox key must be certified by the key it replaces.",
    statusCode: 400,
  });
  const listener = jest.fn();
  stop = subscribeMailKeyMigration(listener);
  await expect(migrateMailAccountInBackground()).resolves.toBeUndefined();
  expect(submit).toHaveBeenCalledTimes(1);
  expect(listener).not.toHaveBeenCalled();
}, 120_000);

it("skips completed accounts before opening any mail key material", async () => {
  await session();
  status.mockResolvedValue(complete);
  const listener = jest.fn();
  stop = subscribeMailKeyMigration(listener);
  await migrateMailAccountInBackground();
  expect(listener).toHaveBeenCalledWith(fixture.expectedVault.userId);
  expect(read).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

it("yields to app timers during software vault key derivation", async () => {
  const importingKey = jest.spyOn(webcrypto.subtle, "importKey");
  const nextFrame = new Promise<void>((resolve) => setTimeout(resolve, 0));
  const sealing = createEncryptedMailVault(
    fixture.expectedVault,
    fixture.passphrase,
    {
      memoryKiB: 8192,
      iterations: 1,
      parallelism: 1,
    },
  );
  await nextFrame;
  const importsBeforeYield = importingKey.mock.calls.length;
  await sealing.finally(() => importingKey.mockRestore());
  expect(importsBeforeYield).toBe(0);
});

it("does not fetch or rotate keys after the signed-in account changes", async () => {
  await session();
  status.mockImplementation(async () => {
    setActiveE2eeSession(null);
    return pending;
  });
  await expect(migrateMailAccountInBackground()).rejects.toThrow(
    "Account session changed",
  );
  expect(read).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

it("waits for password sign-in when a passkey-only session still has a legacy root", async () => {
  await session(false);
  await migrateMailAccountInBackground();
  expect(status).not.toHaveBeenCalled();
});
