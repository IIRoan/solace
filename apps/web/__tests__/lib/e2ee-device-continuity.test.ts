import { accountWithHistory } from "../../../../packages/e2ee/src/__tests__/account-key-fixture";
import { afterEach, expect, it, jest } from "@jest/globals";
import {
  LOCAL_DEVICE_PUBLIC_KEY,
  LOCAL_DEVICE_WRAP_ALGORITHM,
} from "@workspace/e2ee";
import * as crypto from "@/lib/e2ee-crypto";
import { e2eeApiService } from "@/lib/e2ee-api-service";
import {
  getStoredE2eeDevice,
  putStoredE2eeDevice,
  rememberStoredDeviceEnvelopeSalt,
  deleteRecoverableE2eeDevices,
  type StoredE2eeDeviceRecord,
} from "@/lib/e2ee-storage";
import { peekPendingAuthPassword } from "@/lib/e2ee-password-cache";
import { ensureE2eeBootstrap, resetE2eeBootstrap } from "@/lib/e2ee-bootstrap";
import { clearActiveE2eeSession } from "@/lib/e2ee-session";
import type { E2eeBootstrapResponse } from "@workspace/calendar-client";

jest.mock("@/lib/e2ee-crypto", () => ({
  ...jest.requireActual<object>("@/lib/e2ee-crypto"),
  isWebCryptoAvailable: () => true,
}));
jest.mock("@/lib/e2ee-api-service", () => ({
  e2eeApiService: {
    getBootstrap: jest.fn(),
    upsertDevice: jest.fn(),
    upsertPasswordEnvelope: jest.fn(),
  },
}));
jest.mock("@/lib/e2ee-storage", () => ({
  ...jest.requireActual<object>("@/lib/e2ee-storage"),
  getStoredE2eeDevice: jest.fn(),
  putStoredE2eeDevice: jest.fn(),
  rememberStoredDeviceEnvelopeSalt: jest.fn(),
}));

const originalIndexedDb = Object.getOwnPropertyDescriptor(
  globalThis,
  "indexedDB",
);
jest.mock("@/lib/e2ee-password-cache", () => ({
  peekPendingAuthEmail: jest.fn(() => null),
  peekPendingAuthPassword: jest.fn(),
  clearPendingAuthPassword: jest.fn(),
}));

afterEach(() => {
  resetE2eeBootstrap();
  clearActiveE2eeSession();
  jest.resetAllMocks();
  if (originalIndexedDb)
    Object.defineProperty(globalThis, "indexedDB", originalIndexedDb);
  else Reflect.deleteProperty(globalThis, "indexedDB");
});

async function setup(matching: boolean, localExists = true) {
  const local = await crypto.generateAccountKey();
  const remote = await accountWithHistory(
    crypto,
    matching ? local : await crypto.generateAccountKey(),
  );
  const search = await crypto.generateBlindIndexKey();
  const password = "synthetic-passphrase";
  const envelope = await crypto.createPasswordEnvelope(
    remote,
    search,
    password,
  );
  const wrap = await crypto.generateDeviceWrappingKey();
  const date = new Date("2026-01-01T00:00:00.000Z");
  const original: StoredE2eeDeviceRecord = {
    userId: "synthetic",
    deviceId: "older-device",
    publicKey: LOCAL_DEVICE_PUBLIC_KEY,
    privateKey: wrap,
    wrappedAccountKey: await crypto.wrapSymmetricKey(local, wrap),
    wrappedSearchKey: await crypto.wrapSymmetricKey(search, wrap),
    wrapAlgorithm: LOCAL_DEVICE_WRAP_ALGORITHM,
    keyVersion: 1,
    envelopeSalt: "older-confirmed-salt",
    createdAt: date.toISOString(),
    updatedAt: date.toISOString(),
  };
  let stored: StoredE2eeDeviceRecord | null = localExists ? original : null;
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: {
      open: () => {
        const database = {
          close: () => undefined,
          transaction: () => {
            const transaction = { oncomplete: () => undefined };
            const request = (result: unknown) => {
              const operation = { result, onsuccess: () => undefined };
              queueMicrotask(() => {
                operation.onsuccess();
                transaction.oncomplete();
              });
              return operation;
            };
            return Object.assign(transaction, {
              objectStore: () => ({
                getAll: () => request(stored ? [stored] : []),
                delete: () => {
                  stored = null;
                  return request(undefined);
                },
              }),
            });
          },
        };
        const open = { result: database, onsuccess: () => undefined };
        queueMicrotask(() => open.onsuccess());
        return open;
      },
    },
  });
  const committed = {
    ...envelope,
    kdfMemoryKiB: envelope.kdfMemoryKiB ?? null,
    kdfParallelism: envelope.kdfParallelism ?? null,
    id: "envelope",
    userId: original.userId,
    createdAt: date,
    updatedAt: date,
  };
  const bootstrap: E2eeBootstrapResponse = {
    enabled: true,
    algorithms: {
      content: "AES-GCM-256",
      blindIndex: "HMAC-SHA-256",
      wrapping: LOCAL_DEVICE_WRAP_ALGORITHM,
      passwordWrapping: "AES-GCM-256",
    },
    calendars: [],
    devices: [],
    passwordEnvelope: localExists ? committed : null,
  };
  jest.mocked(peekPendingAuthPassword).mockReturnValue(password);
  jest.mocked(e2eeApiService.getBootstrap).mockResolvedValue(bootstrap);
  jest
    .mocked(e2eeApiService.upsertPasswordEnvelope)
    .mockResolvedValue(committed);
  jest.mocked(getStoredE2eeDevice).mockImplementation(async () => stored);
  jest.mocked(putStoredE2eeDevice).mockImplementation(async (next) => {
    stored = next;
  });
  jest
    .mocked(rememberStoredDeviceEnvelopeSalt)
    .mockImplementation(async (_userId, _deviceId, salt) => {
      if (stored) stored = { ...stored, envelopeSalt: salt ?? undefined };
    });
  jest
    .mocked(e2eeApiService.upsertDevice)
    .mockImplementation(async (request) => ({
      ...request,
      id: "device-row",
      userId: original.userId,
      deviceLabel: null,
      wrappedAccountKey: "",
      wrappedSearchKey: "",
      publicKeyAlgorithm:
        request.publicKeyAlgorithm ?? LOCAL_DEVICE_WRAP_ALGORITHM,
      wrapAlgorithm: request.wrapAlgorithm ?? LOCAL_DEVICE_WRAP_ALGORITHM,
      keyVersion: request.keyVersion ?? 1,
      createdAt: date,
      updatedAt: date,
      lastSeenAt: date,
    }));
  return { local, remote, original, committed, read: () => stored };
}

it.each([
  ["without a password", null, false],
  ["with an envelope that cannot be opened", "synthetic-wrong-password", false],
  ["with the earlier salt reused on another generation", null, true],
] as const)(
  "preserves legacy ciphertext through ordinary sign-out %s",
  async (_reason, password, reuseSalt) => {
    const { local, original, committed, read } = await setup(false);
    if (reuseSalt) original.envelopeSalt = committed.kdfSalt;
    jest.mocked(peekPendingAuthPassword).mockReturnValue(password);
    const ciphertext = await crypto.encryptJsonPayload(
      local,
      "synthetic-before-cold-start",
    );
    const result = await ensureE2eeBootstrap(original.userId);
    expect(result.activated).toBe(false);
    expect(read()?.envelopeSalt).toBeUndefined();
    await deleteRecoverableE2eeDevices();
    const stored = read();
    if (!stored)
      throw new Error("Sign-out deleted the only local recovery copy.");
    const restored = await crypto.unwrapAccountKey(
      stored.wrappedAccountKey,
      stored.privateKey,
    );
    await expect(crypto.decryptJsonPayload(restored, ciphertext)).resolves.toBe(
      "synthetic-before-cold-start",
    );
  },
);

it("still deletes a local copy once the current password envelope proves recovery", async () => {
  const { original, read } = await setup(true);
  await expect(ensureE2eeBootstrap(original.userId)).resolves.toMatchObject({
    activated: true,
  });
  expect(read()?.envelopeSalt).toBeTruthy();
  await deleteRecoverableE2eeDevices();
  expect(read()).toBeNull();
});

it.each([true, false])(
  "preserves the only local copy when remote history matches=%s",
  async (matching) => {
    const { local, original, read } = await setup(matching);
    const ciphertext = await crypto.encryptJsonPayload(
      local,
      "synthetic-local-only",
    );
    const result = await ensureE2eeBootstrap(original.userId);
    expect(result.activated).toBe(matching);
    const stored = read();
    if (!stored) throw new Error("The local recovery record was lost.");
    if (!matching) {
      expect(result.recoveryNeeded).toBe(true);
      expect(stored.privateKey).toBe(original.privateKey);
      expect(stored.wrappedAccountKey).toBe(original.wrappedAccountKey);
      expect(stored.envelopeSalt).toBeUndefined();
      expect(e2eeApiService.upsertDevice).not.toHaveBeenCalled();
    }
    const restored = await crypto.unwrapAccountKey(
      stored.wrappedAccountKey,
      stored.privateKey,
    );
    await expect(crypto.decryptJsonPayload(restored, ciphertext)).resolves.toBe(
      "synthetic-local-only",
    );
  },
);

it("opens the committed envelope when another first device wins enrollment", async () => {
  const { remote, original, read } = await setup(false, false);
  const ciphertext = await crypto.encryptJsonPayload(
    remote,
    "synthetic-committed-root",
  );
  await expect(ensureE2eeBootstrap(original.userId)).resolves.toMatchObject({
    activated: true,
  });
  expect(e2eeApiService.upsertPasswordEnvelope).toHaveBeenCalledWith(
    expect.objectContaining({ createOnly: true }),
    expect.anything(),
  );
  const stored = read();
  if (!stored) throw new Error("No enrolled device.");
  const restored = await crypto.unwrapAccountKey(
    stored.wrappedAccountKey,
    stored.privateKey,
  );
  await expect(crypto.decryptJsonPayload(restored, ciphertext)).resolves.toBe(
    "synthetic-committed-root",
  );
});
