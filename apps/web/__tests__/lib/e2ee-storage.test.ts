import { afterEach, beforeEach, expect, it } from "@jest/globals";
import {
  deleteRecoverableE2eeDevices,
  markStoredEventContentBound,
  putStoredE2eeDevice,
  rememberStoredDeviceEnvelopeSalt,
  compareAndReplaceStoredRetainedProgress,
  type StoredE2eeDeviceRecord,
} from "@/lib/e2ee-storage";

type FakeRequest = {
  result: unknown;
  onsuccess: (() => void) | null;
  onupgradeneeded: (() => void) | null;
};

let disk = new Map<string, Record<string, unknown>>();
let writeLock: Promise<void> = Promise.resolve();
const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");

function request(): FakeRequest {
  return { result: undefined, onsuccess: null, onupgradeneeded: null };
}

/** Readwrite transactions run one at a time, like IndexedDB's scope locking; reads see committed data. */
function transaction(_store: string, mode: IDBTransactionMode) {
  let release = () => {};
  const ready = mode === "readwrite" ? writeLock : Promise.resolve();
  if (mode === "readwrite")
    writeLock = new Promise((resolve) => (release = resolve));
  let pending = 0;
  const tx = {
    oncomplete: null as (() => void) | null,
    onerror: null as (() => void) | null,
    onabort: null as (() => void) | null,
    objectStore: () => store,
  };
  const settle = () =>
    setTimeout(() => {
      if (pending > 0) return;
      release();
      tx.oncomplete?.();
    }, 0);
  const run = (operation: () => unknown) => {
    const result = request();
    pending += 1;
    ready
      .then(() => new Promise((resolve) => setTimeout(resolve, 0)))
      .then(() => {
        result.result = operation();
        result.onsuccess?.();
        pending -= 1;
        settle();
      });
    return result;
  };
  const store = {
    get: (key: string) => run(() => structuredClone(disk.get(key))),
    getAll: () =>
      run(() => [...disk.values()].map((value) => structuredClone(value))),
    put: (value: Record<string, unknown>) =>
      run(() => disk.set(String(value.userId), structuredClone(value))),
    delete: (key: string) => run(() => disk.delete(key)),
  };
  return tx;
}

beforeEach(() => {
  disk = new Map([["user-1", { userId: "user-1", deviceId: "device-1" }]]);
  writeLock = Promise.resolve();
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: {
      open() {
        const result = request();
        queueMicrotask(() => {
          result.result = { close() {}, transaction };
          result.onsuccess?.();
        });
        return result;
      },
    },
  });
});

afterEach(() => {
  if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
  else Reflect.deleteProperty(globalThis, "indexedDB");
});

it("keeps both concurrent updates of the device record", async () => {
  await Promise.all([
    rememberStoredDeviceEnvelopeSalt("user-1", "device-1", "salt"),
    markStoredEventContentBound("user-1"),
  ]);

  expect(disk.get("user-1")).toEqual({
    userId: "user-1",
    deviceId: "device-1",
    envelopeSalt: "salt",
    eventContentBound: true,
  });
});

it("never writes back a stale record when sign-out cleanup overlaps an envelope update", async () => {
  disk.set("user-1", {
    userId: "user-1",
    deviceId: "device-1",
    eventContentBound: true,
  });

  await Promise.all([
    deleteRecoverableE2eeDevices(),
    rememberStoredDeviceEnvelopeSalt("user-1", "device-1", "salt"),
  ]);

  expect(disk.get("user-1")).toEqual({
    userId: "user-1",
    deviceId: "device-1",
    envelopeSalt: "salt",
  });
});

it("deletes only the listed devices, and never one that may hold the only keys", async () => {
  disk = new Map([
    ["user-1", { userId: "user-1", deviceId: "old", envelopeSalt: "salt" }],
    ["user-2", { userId: "user-2", deviceId: "new", envelopeSalt: "salt" }],
    ["user-3", { userId: "user-3", deviceId: "only-copy" }],
  ]);

  await deleteRecoverableE2eeDevices(["old", "only-copy"]);
  expect([...disk.keys()]).toEqual(["user-2", "user-3"]);

  await deleteRecoverableE2eeDevices();
  expect([...disk.keys()]).toEqual(["user-3"]);
});

it("keeps a binding marker committed by another tab while replacing the device", async () => {
  const record: StoredE2eeDeviceRecord = {
    userId: "user-1",
    deviceId: "replacement",
    publicKey: "local-key",
    privateKey: {
      algorithm: { name: "AES-GCM" },
      type: "secret",
      extractable: false,
      usages: ["encrypt", "decrypt"],
    },
    wrappedAccountKey: "synthetic-root-wrap",
    wrappedSearchKey: "synthetic-search-wrap",
    wrapAlgorithm: "AES-GCM-256-LOCAL-v2",
    keyVersion: 2,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  await Promise.all([
    markStoredEventContentBound(record.userId),
    putStoredE2eeDevice(record),
  ]);
  expect(disk.get(record.userId)).toMatchObject({
    deviceId: "replacement",
    eventContentBound: true,
  });
});

it("serializes competing cursor checkpoints without replacing other device fields", async () => {
  const original = {
    ...disk.get("user-1"),
    wrappedAccountKey: "last-readable-key",
    unknown: { keep: true },
  };
  disk.set("user-1", original);
  const results = await Promise.all([
    compareAndReplaceStoredRetainedProgress(
      "user-1",
      "device-1",
      null,
      "ciphertext-a",
      () => true,
    ),
    compareAndReplaceStoredRetainedProgress(
      "user-1",
      "device-1",
      null,
      "ciphertext-b",
      () => true,
    ),
  ]);
  expect(results.sort()).toEqual([false, true]);
  expect(disk.get("user-1")).toEqual({
    ...original,
    retainedContentProgress: "ciphertext-a",
  });
  expect(
    await compareAndReplaceStoredRetainedProgress(
      "user-2",
      "device-1",
      null,
      "foreign",
      () => true,
    ),
  ).toBe(false);
  expect(
    await compareAndReplaceStoredRetainedProgress(
      "user-1",
      "device-2",
      "ciphertext-a",
      "foreign",
      () => true,
    ),
  ).toBe(false);
});

it("refuses an old unlock's checkpoint queued behind another transaction", async () => {
  let unlock = {};
  const captured = unlock;
  const pending = compareAndReplaceStoredRetainedProgress(
    "user-1",
    "device-1",
    null,
    "old-unlock",
    () => captured === unlock,
  );
  unlock = {};
  expect(await pending).toBe(false);
  expect(disk.get("user-1")).toEqual({
    userId: "user-1",
    deviceId: "device-1",
  });
  expect(
    await compareAndReplaceStoredRetainedProgress(
      "user-1",
      "device-1",
      null,
      "new-unlock",
      () => true,
    ),
  ).toBe(true);
});

it("clears progress on retained-key sign-out and never resurrects it during refresh", async () => {
  const record = {
    userId: "user-1",
    deviceId: "device-1",
    wrappedAccountKey: "last-readable-key",
    retainedContentProgress: "encrypted-cursor",
    unknown: true,
  };
  disk.set("user-1", record);
  await Promise.all([
    deleteRecoverableE2eeDevices(),
    putStoredE2eeDevice(record as unknown as StoredE2eeDeviceRecord),
  ]);
  expect(disk.get("user-1")).toMatchObject({
    wrappedAccountKey: "last-readable-key",
    unknown: true,
  });
  expect(disk.get("user-1")?.retainedContentProgress).toBeUndefined();
});

it("preserves a committed progress field when refreshing the same device", async () => {
  const record = {
    userId: "user-1",
    deviceId: "device-1",
    wrappedAccountKey: "last-readable-key",
    retainedContentProgress: "encrypted-cursor",
  };
  disk.set("user-1", record);
  await putStoredE2eeDevice({
    ...record,
    wrappedAccountKey: "new-local-wrap",
    retainedContentProgress: undefined,
  } as StoredE2eeDeviceRecord);
  expect(disk.get("user-1")).toMatchObject({
    wrappedAccountKey: "new-local-wrap",
    retainedContentProgress: "encrypted-cursor",
  });
});

it("replaces a corrupt non-string cursor field without replacing the device record", async () => {
  const original = {
    ...disk.get("user-1"),
    wrappedAccountKey: "last-readable-key",
    retainedContentProgress: { invalid: true },
  };
  disk.set("user-1", original);
  expect(
    await compareAndReplaceStoredRetainedProgress(
      "user-1",
      "device-1",
      null,
      "encrypted-reset",
      () => true,
    ),
  ).toBe(true);
  expect(disk.get("user-1")).toEqual({
    ...original,
    retainedContentProgress: "encrypted-reset",
  });
});

it("does not promote a corrupt truthy bound-content marker during refresh", async () => {
  disk.set("user-1", {
    userId: "user-1",
    deviceId: "device-1",
    eventContentBound: "corrupt",
  });
  await putStoredE2eeDevice({
    userId: "user-1",
    deviceId: "device-1",
    wrappedAccountKey: "last-readable-key",
  } as StoredE2eeDeviceRecord);
  expect(disk.get("user-1")?.eventContentBound).toBeUndefined();
});
