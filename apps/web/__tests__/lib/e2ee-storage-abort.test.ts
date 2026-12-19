import { afterEach, expect, it, jest } from "@jest/globals";
import { deleteStoredE2eeDevice } from "../../lib/e2ee-storage";
import { putStoredMailVault } from "../../lib/mail/vault-storage";
import { deleteStoredDerivedVaultKey } from "../../lib/mail/derived-vault-key-storage";

const stores = [
  ["device key", deleteStoredE2eeDevice],
  ["mail vault", (email: string) => putStoredMailVault({
    email,
    vaultVersion: 1,
    encryptedVaultB64: "sealed",
    kdf: "argon2id",
    kdfParams: { saltB64: "salt", memoryKiB: 8, iterations: 1, parallelism: 1 },
  })],
  ["derived vault key", deleteStoredDerivedVaultKey],
] as const;

const original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");

afterEach(() => {
  if (original) Object.defineProperty(globalThis, "indexedDB", original);
  else Reflect.deleteProperty(globalThis, "indexedDB");
});

function storage() {
  let started = () => {};
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const operation = { result: undefined, onsuccess: () => undefined };
  const transaction = {
    error: new Error("The device-key transaction was aborted"),
    oncomplete: () => undefined,
    onabort: () => undefined,
    objectStore: () => {
      started();
      return { delete: () => operation, put: () => operation };
    },
  };
  const database = { close: jest.fn(), transaction: () => transaction };
  const open = { result: database, onsuccess: () => undefined };
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: {
      open: () => {
        queueMicrotask(() => open.onsuccess());
        return open;
      },
    },
  });
  return { operation, transaction, database, ready };
}

it.each(stores)(
  "acknowledges a %s write only after IndexedDB commits it",
  async (_name, remove) => {
    const { operation, transaction, database, ready } = storage();
    let committed = false;
    const pending = remove("user-test").then(() => {
      committed = true;
    });
    await ready;
    operation.onsuccess();
    await Promise.resolve();
    expect(committed).toBe(false);
    transaction.oncomplete();
    await pending;
    expect(committed).toBe(true);
    expect(database.close).toHaveBeenCalled();
  },
);

it.each(stores)(
  "reports an aborted %s write even after the individual request succeeded",
  async (_name, remove) => {
    const { operation, transaction, ready } = storage();
    const pending = remove("user-test");
    const rejected = expect(pending).rejects.toThrow("transaction was aborted");
    await ready;
    operation.onsuccess();
    transaction.onabort();
    await rejected;
  },
);
