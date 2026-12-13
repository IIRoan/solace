import { webcrypto } from "node:crypto";
import { stubArgon2id } from "../../../e2ee/src/__tests__/envelope-fixtures";
import {
  createE2eeModule,
  getAccountKeyVersion,
  deriveNotificationKeyBytes,
  importNotificationKey,
  encryptNotificationLead,
  decryptNotificationLead,
} from "@workspace/e2ee";
import { createNativeCryptoProvider } from "./native-crypto-provider";
import {
  registerDeviceForSession,
  migratePasswordAccountKeys,
  unwrapStoredDeviceKeys,
} from "./native-e2ee-provider";
import {
  readChunkedSecureValue,
  writeChunkedSecureValue,
} from "./secure-store-chunked";
import { SECURE_STORE_KEYS } from "./constants";
import * as SecureStore from "expo-secure-store";
import { calendarApiService } from "./api";

jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));
jest.mock("expo-crypto", () => {
  const crypto =
    jest.requireActual<typeof import("node:crypto")>("node:crypto");
  return {
    randomUUID: () => crypto.randomUUID(),
    getRandomValues: (buffer: Uint8Array) =>
      crypto.webcrypto.getRandomValues(buffer),
  };
});
jest.mock("./api", () => ({
  getAuthHeaders: () => ({}),
  calendarApiService: { migrateAccountKeys: jest.fn() },
}));
jest.mock("expo-secure-store", () => ({
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock("./secure-store-chunked", () => {
  const values = new Map<string, string>();
  return {
    writeChunkedSecureValue: async (key: string, value: string) => {
      values.set(key, value);
    },
    readChunkedSecureValue: async (key: string) => values.get(key) ?? null,
    deleteChunkedSecureValue: async (key: string) => {
      values.delete(key);
    },
  };
});

it("restores a migrated native device from secure local storage and ignores substituted server copies", async () => {
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: webcrypto,
  });
  const e2ee = createE2eeModule(createNativeCryptoProvider(), {
    argon2id: stubArgon2id,
  });
  const old = await e2ee.generateAccountKey();
  const account = await e2ee.migrateAccountKey(old);
  const search = await e2ee.generateBlindIndexKey();
  const originalFetch = globalThis.fetch;
  const fetchMock = jest.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response("{}", { status: 200 }),
  );
  globalThis.fetch = fetchMock;
  try {
    const session = await registerDeviceForSession({
      e2ee,
      userId: "user-test",
      apiBaseUrl: "https://api.solace.test",
      accountKey: account,
      blindIndexKey: search,
      envelopeSalt: "envelope-test",
    });
    const stored = await readChunkedSecureValue(
      SECURE_STORE_KEYS.E2EE_PRIVATE_KEY,
    );
    expect(stored).not.toBeNull();
    if (!stored) throw new Error("Missing secure device key.");
    const restored = await unwrapStoredDeviceKeys(
      e2ee,
      stored,
      session.deviceId,
    );
    if (!restored) throw new Error("Missing local device key.");
    expect(getAccountKeyVersion(restored.accountKey)).toBe(2);
    for (const key of [old, account]) {
      const message = await e2ee.encryptJsonPayload(
        key,
        "still readable",
        "test",
      );
      expect(
        await e2ee.decryptJsonPayload(restored.accountKey, message, "test"),
      ).toBe("still readable");
    }
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        body: expect.stringContaining('"publicKey":"local-device-key-v2"'),
      }),
    );
    expect(JSON.stringify(fetchMock.mock.calls[0]?.[1]?.body)).not.toContain(
      stored,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

it("stops a late device registration before persisting keys after the account changes", async () => {
  jest.clearAllMocks();
  const e2ee = createE2eeModule(createNativeCryptoProvider(), {
    argon2id: stubArgon2id,
  });
  const accountKey = await e2ee.migrateAccountKey(
    await e2ee.generateAccountKey(),
  );
  const blindIndexKey = await e2ee.generateBlindIndexKey();
  let current = true;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = jest.fn(async () => {
    current = false;
    return new Response("{}", { status: 200 });
  });
  try {
    await expect(
      registerDeviceForSession({
        e2ee,
        accountKey,
        blindIndexKey,
        userId: "previous-account",
        apiBaseUrl: "https://api.solace.test",
        envelopeSalt: "previous-envelope",
        isCurrent: () => current,
      }),
    ).rejects.toThrow("Account session changed");
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
  } finally {
    globalThis.fetch = originalFetch;
  }
});

it("keeps the active device snapshot when an older restore finishes after an account change", async () => {
  const e2ee = createE2eeModule(createNativeCryptoProvider(), {
    argon2id: stubArgon2id,
  });
  const wrappingKey = await e2ee.generateDeviceWrappingKey();
  const accountKey = await e2ee.generateAccountKey();
  const searchKey = await e2ee.generateBlindIndexKey();
  const device = {
    deviceId: "interrupted-legacy-restore",
    wrappedAccountKey: await e2ee.wrapSymmetricKey(accountKey, wrappingKey),
    wrappedSearchKey: await e2ee.wrapSymmetricKey(searchKey, wrappingKey),
  };
  const jwk = await createNativeCryptoProvider().subtle.exportKey(
    "jwk",
    wrappingKey,
  );
  await writeChunkedSecureValue(
    SECURE_STORE_KEYS.E2EE_DEVICE_KEYS,
    JSON.stringify(device),
  );
  const before = await readChunkedSecureValue(
    SECURE_STORE_KEYS.E2EE_DEVICE_KEYS,
  );
  let current = true;
  const unwrap = e2ee.unwrapBlindIndexKey.bind(e2ee);
  jest
    .spyOn(e2ee, "unwrapBlindIndexKey")
    .mockImplementationOnce(async (...args) => {
      const key = await unwrap(...args);
      current = false;
      return key;
    });
  await expect(
    unwrapStoredDeviceKeys(
      e2ee,
      JSON.stringify(jwk),
      device.deviceId,
      () => current,
    ),
  ).rejects.toThrow("Account session changed");
  expect(await readChunkedSecureValue(SECURE_STORE_KEYS.E2EE_DEVICE_KEYS)).toBe(
    before,
  );
});

it.each([false, true])(
  "does not activate native legacy writers after migration fails: changed=%s",
  async (changed) => {
    const e2ee = createE2eeModule(createNativeCryptoProvider(), {
      argon2id: stubArgon2id,
    });
    const accountKey = await e2ee.generateAccountKey();
    const blindIndexKey = await e2ee.generateBlindIndexKey();
    const envelope = await e2ee.createPasswordEnvelope(
      accountKey,
      blindIndexKey,
      "existing-password",
    );
    jest
      .mocked(calendarApiService.migrateAccountKeys)
      .mockRejectedValueOnce({ statusCode: 503 });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(
      async () =>
        new Response(
          JSON.stringify({
            devices: [],
            passwordEnvelope: changed
              ? { ...envelope, wrappedAccountKey: "changed-elsewhere" }
              : envelope,
          }),
          { status: 200 },
        ),
    );
    const stored = {
      ...envelope,
      kdfMemoryKiB: envelope.kdfMemoryKiB ?? null,
      kdfParallelism: envelope.kdfParallelism ?? null,
      id: "envelope",
      userId: "user-test",
      createdAt: new Date("2026-11-30T00:00:00.000Z"),
      updatedAt: new Date("2026-11-30T00:00:00.000Z"),
    };
    try {
      const migration = migratePasswordAccountKeys(
        e2ee,
        "https://api.solace.test",
        "existing-password",
        "owner@example.test",
        stored,
        { accountKey, blindIndexKey },
      );
      await expect(migration).rejects.toEqual({ statusCode: 503 });
    } finally {
      globalThis.fetch = originalFetch;
    }
  },
);

it("binds background writes to one native unlock instance", async () => {
  const { createNativeE2eeProvider } = await import("./native-e2ee-provider");
  const e2ee = createE2eeModule(createNativeCryptoProvider());
  const accountKey = await e2ee.generateAccountKey();
  const blindIndexKey = await e2ee.generateBlindIndexKey();
  const original = {
    userId: "synthetic-user",
    deviceId: "synthetic-device",
    apiBaseUrl: "https://api.solace.test",
    accountKey,
    blindIndexKey,
  };
  let session: typeof original | null = original;
  const provider = createNativeE2eeProvider({
    getSession: () => session,
    getPendingBootstrap: () => null,
    getModule: async () => e2ee,
  });
  const isCurrent = await provider.captureSessionGuard();
  expect(isCurrent()).toBe(true);
  session = { ...original };
  expect(isCurrent()).toBe(false);
  const next = await provider.captureSessionGuard();
  expect(next()).toBe(true);
  session = null;
  expect(next()).toBe(false);
});

async function notificationFixture() {
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: webcrypto,
  });
  const crypto = createNativeCryptoProvider();
  const e2ee = createE2eeModule(crypto);
  const retired = await e2ee.generateAccountKey();
  const accountKey = await e2ee.migrateAccountKey(retired);
  const oldKey = await importNotificationKey(
    crypto,
    await deriveNotificationKeyBytes(crypto, retired),
  );
  const currentKey = await importNotificationKey(
    crypto,
    await deriveNotificationKeyBytes(crypto, accountKey),
  );
  const original = {
    userId: "synthetic-user",
    deviceId: "synthetic-device",
    apiBaseUrl: "https://api.solace.test",
    accountKey,
    blindIndexKey: await e2ee.generateBlindIndexKey(),
  };
  let session: typeof original | null = original;
  const { createNativeE2eeProvider } = await import("./native-e2ee-provider");
  const provider = createNativeE2eeProvider({
    getSession: () => session,
    getPendingBootstrap: () => null,
    getModule: async () => e2ee,
  });
  return {
    crypto,
    oldKey,
    currentKey,
    provider,
    value: await encryptNotificationLead(crypto, oldKey, "event", 17),
    changeSession: (signOut: boolean) => {
      session = signOut ? null : { ...original };
    },
  };
}

it("reseals notification wires through the native adapter with real current-root crypto", async () => {
  const { crypto, oldKey, currentKey, provider, value } =
    await notificationFixture();
  const sealed = await provider.resealNotificationValue("event", "lead", value);
  expect(sealed).not.toBe(value);
  if (!sealed) throw new Error("Missing resealed notification");
  await expect(
    decryptNotificationLead(crypto, currentKey, "event", sealed),
  ).resolves.toBe(17);
  await expect(
    decryptNotificationLead(crypto, oldKey, "event", sealed),
  ).rejects.toThrow();
  await expect(
    provider.resealNotificationValue("event", "lead", sealed),
  ).resolves.toBe(sealed);
  await expect(
    provider.resealNotificationValue("another-event", "lead", value),
  ).resolves.toBeNull();
});

it.each([false, true])(
  "drops native notification crypto after session replacement: signOut=%s",
  async (signOut) => {
    const { provider, value, changeSession } = await notificationFixture();
    const encrypt = webcrypto.subtle.encrypt.bind(webcrypto.subtle);
    const spy = jest
      .spyOn(webcrypto.subtle, "encrypt")
      .mockImplementationOnce(async (...args) => {
        const sealed = await encrypt(...args);
        changeSession(signOut);
        return sealed;
      });
    try {
      await expect(
        provider.resealNotificationValue("event", "lead", value),
      ).resolves.toBeNull();
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  },
);

async function progressFixture() {
  jest.clearAllMocks();
  const values = new Map<string, string>();
  jest
    .mocked(SecureStore.getItemAsync)
    .mockImplementation(async (key) => values.get(key) ?? null);
  jest
    .mocked(SecureStore.setItemAsync)
    .mockImplementation(async (key, value) => {
      values.set(key, value);
    });
  jest.mocked(SecureStore.deleteItemAsync).mockImplementation(async (key) => {
    values.delete(key);
  });
  const e2ee = createE2eeModule(createNativeCryptoProvider(), {
    argon2id: stubArgon2id,
  });
  let session = {
    userId: "synthetic-user",
    deviceId: "synthetic-device",
    apiBaseUrl: "http://api.test",
    accountKey: await e2ee.migrateAccountKey(await e2ee.generateAccountKey()),
    blindIndexKey: await e2ee.generateBlindIndexKey(),
  };
  const { createNativeE2eeProvider } = await import("./native-e2ee-provider");
  const provider = createNativeE2eeProvider({
    getSession: () => session,
    getPendingBootstrap: () => null,
    getModule: async () => e2ee,
  });
  return {
    values,
    provider,
    reUnlock: () => {
      session = { ...session };
    },
    switchOwner: () => {
      session = { ...session, userId: "another-synthetic-user" };
    },
  };
}

it("serializes native progress CAS, binds its owner, and leaves key slots unchanged", async () => {
  const { values, provider, switchOwner } = await progressFixture();
  values.set(SECURE_STORE_KEYS.E2EE_DEVICE_ID, "last-readable-device");
  const guard = await provider.captureSessionGuard();
  const outcomes = await Promise.all([
    provider.compareAndReplaceRetainedContentProgress(
      null,
      "encrypted-a",
      guard,
    ),
    provider.compareAndReplaceRetainedContentProgress(
      null,
      "encrypted-b",
      guard,
    ),
  ]);
  expect(outcomes).toEqual([true, false]);
  expect(await provider.readRetainedContentProgress(guard)).toBe("encrypted-a");
  expect(values.get(SECURE_STORE_KEYS.E2EE_DEVICE_ID)).toBe(
    "last-readable-device",
  );
  switchOwner();
  const other = await provider.captureSessionGuard();
  expect(await provider.readRetainedContentProgress(other)).toBeNull();
  expect(
    await provider.compareAndReplaceRetainedContentProgress(
      "encrypted-a",
      "foreign",
      other,
    ),
  ).toBe(false);
});

it("cancels both an in-flight read and queued checkpoint after same-account re-unlock", async () => {
  const { values, provider, reUnlock } = await progressFixture();
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest.mocked(SecureStore.getItemAsync).mockImplementationOnce(async () => {
    started();
    await blocked;
    return null;
  });
  const old = await provider.captureSessionGuard();
  const first = provider.compareAndReplaceRetainedContentProgress(
    null,
    "old-a",
    old,
  );
  const rejectedFirst = expect(first).rejects.toThrow("session changed");
  await ready;
  const second = provider.compareAndReplaceRetainedContentProgress(
    null,
    "old-b",
    old,
  );
  const rejectedSecond = expect(second).rejects.toThrow("session changed");
  reUnlock();
  const current = await provider.captureSessionGuard();
  const next = provider.compareAndReplaceRetainedContentProgress(
    null,
    "current",
    current,
  );
  release();
  await Promise.all([rejectedFirst, rejectedSecond]);
  expect(await next).toBe(true);
  expect(
    JSON.parse(values.get(SECURE_STORE_KEYS.E2EE_RETAINED_CONTENT_PROGRESS)!),
  ).toMatchObject({ encrypted: "current" });
});

it("clears native progress on sign-out while keeping the last readable device keys", async () => {
  const { values, provider } = await progressFixture();
  values.set(SECURE_STORE_KEYS.E2EE_DEVICE_ID, "last-readable-device");
  await writeChunkedSecureValue(
    SECURE_STORE_KEYS.E2EE_DEVICE_KEYS,
    "last-readable-wrapped-keys",
  );
  const guard = await provider.captureSessionGuard();
  await provider.compareAndReplaceRetainedContentProgress(
    null,
    "encrypted-progress",
    guard,
  );
  const { clearRecoverableStoredDevice } =
    await import("./native-e2ee-provider");
  await clearRecoverableStoredDevice();
  expect(values.has(SECURE_STORE_KEYS.E2EE_RETAINED_CONTENT_PROGRESS)).toBe(
    false,
  );
  expect(values.get(SECURE_STORE_KEYS.E2EE_DEVICE_ID)).toBe(
    "last-readable-device",
  );
  expect(await readChunkedSecureValue(SECURE_STORE_KEYS.E2EE_DEVICE_KEYS)).toBe(
    "last-readable-wrapped-keys",
  );
});

it("recovers a corrupt native cursor slot without modifying account keys", async () => {
  const { values, provider } = await progressFixture();
  values.set(SECURE_STORE_KEYS.E2EE_RETAINED_CONTENT_PROGRESS, "{");
  const guard = await provider.captureSessionGuard();
  expect(await provider.readRetainedContentProgress(guard)).toBeNull();
  expect(
    await provider.compareAndReplaceRetainedContentProgress(
      null,
      "encrypted-reset",
      guard,
    ),
  ).toBe(true);
  expect(await provider.readRetainedContentProgress(guard)).toBe(
    "encrypted-reset",
  );
});

it("invalidates an in-flight checkpoint before retained-key sign-out cleanup", async () => {
  const { values, provider, reUnlock } = await progressFixture();
  values.set(SECURE_STORE_KEYS.E2EE_DEVICE_ID, "last-readable-device");
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest.mocked(SecureStore.getItemAsync).mockImplementationOnce(async () => {
    started();
    await wait;
    return null;
  });
  const guard = await provider.captureSessionGuard();
  const checkpoint = provider.compareAndReplaceRetainedContentProgress(
    null,
    "late-progress",
    guard,
  );
  const rejected = expect(checkpoint).rejects.toThrow("session changed");
  await ready;
  const { clearRecoverableStoredDevice } =
    await import("./native-e2ee-provider");
  const clearing = clearRecoverableStoredDevice();
  expect(guard()).toBe(false);
  release();
  await rejected;
  await clearing;
  expect(values.has(SECURE_STORE_KEYS.E2EE_RETAINED_CONTENT_PROGRESS)).toBe(
    false,
  );
  expect(values.get(SECURE_STORE_KEYS.E2EE_DEVICE_ID)).toBe(
    "last-readable-device",
  );
  expect((await provider.captureSessionGuard())()).toBe(false);
  reUnlock();
  expect((await provider.captureSessionGuard())()).toBe(true);
});

it.each([" ".repeat(16385), '{"junk":"' + "é".repeat(9000) + '"}'])(
  "bounds corrupt SecureStore wrapper bytes before parsing",
  async (oversized) => {
    const { values, provider } = await progressFixture();
    values.set(SECURE_STORE_KEYS.E2EE_RETAINED_CONTENT_PROGRESS, oversized);
    const guard = await provider.captureSessionGuard();
    const parse = jest.spyOn(JSON, "parse");
    try {
      expect(await provider.readRetainedContentProgress(guard)).toBeNull();
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
    expect(
      await provider.compareAndReplaceRetainedContentProgress(
        null,
        "x".repeat(2048),
        guard,
      ),
    ).toBe(true);
    expect(await provider.readRetainedContentProgress(guard)).toBe(
      "x".repeat(2048),
    );
  },
);
