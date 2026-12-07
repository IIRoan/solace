export const E2EE_DATABASE_NAME = "solace-e2ee";
const DATABASE_VERSION = 1;
const STORE_NAME = "device-bootstrap";

export interface StoredE2eeDeviceRecord {
  userId: string;
  deviceId: string;
  publicKey: string;
  privateKey: CryptoKey;
  wrappedAccountKey: string;
  wrappedSearchKey: string;
  wrapAlgorithm: string;
  keyVersion: number;
  createdAt: string;
  updatedAt: string;
  /** Salt of the password envelope known to hold this record's account key; without it sign-out keeps the record. */
  envelopeSalt?: string;
  /** Set once every event of the account is bound to its row id; unbound event content is refused from then on. */
  eventContentBound?: boolean;
  /** Account-key ciphertext only; cleared on sign-out even when the last readable key is kept. */
  retainedContentProgress?: string;
}

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(E2EE_DATABASE_NAME, DATABASE_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: "userId" });
      }
    };

    request.onsuccess = () => {
      resolve(request.result);
    };

    request.onerror = () => {
      reject(request.error ?? new Error("Failed to open E2EE storage"));
    };
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  callback: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | null> {
  const database = await openDatabase();

  if (!database) {
    return null;
  }

  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, mode);
      let result: T | null = null;
      transaction.oncomplete = () => resolve(result);
      const failed = () =>
        reject(transaction.error ?? new Error("IndexedDB transaction failed"));
      transaction.onerror = failed;
      transaction.onabort = failed;
      const request = callback(transaction.objectStore(STORE_NAME));
      request.onsuccess = () => {
        result = (request.result as T | undefined) ?? null;
      };
      request.onerror = () =>
        reject(request.error ?? new Error("IndexedDB request failed"));
    });
  } finally {
    database.close();
  }
}

export async function getStoredE2eeDevice(
  userId: string,
): Promise<StoredE2eeDeviceRecord | null> {
  return withStore<StoredE2eeDeviceRecord>("readonly", (store) =>
    store.get(userId),
  );
}

export async function putStoredE2eeDevice(
  record: StoredE2eeDeviceRecord,
): Promise<void> {
  await readWriteStore((store) => {
    const request = store.get(record.userId);
    request.onsuccess = () => {
      const current = request.result as StoredE2eeDeviceRecord | undefined;
      store.put({
        ...record,
        ...(current?.userId === record.userId &&
        current.eventContentBound === true
          ? { eventContentBound: true }
          : {}),
        retainedContentProgress:
          current?.userId === record.userId &&
          current.deviceId === record.deviceId
            ? current.retainedContentProgress
            : undefined,
      });
    };
  });
}

export async function deleteStoredE2eeDevice(userId: string): Promise<void> {
  await withStore("readwrite", (store) => store.delete(userId));
}

/** Runs reads and the writes they decide in one readwrite transaction, so concurrent updates never write back a stale copy. */
async function readWriteStore(
  run: (store: IDBObjectStore) => void,
): Promise<void> {
  const database = await openDatabase();
  if (!database) return;

  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      transaction.oncomplete = () => resolve();
      const failed = () =>
        reject(transaction.error ?? new Error("IndexedDB transaction failed"));
      transaction.onerror = failed;
      transaction.onabort = failed;
      run(transaction.objectStore(STORE_NAME));
    });
  } finally {
    database.close();
  }
}

async function updateStoredE2eeDevice(
  userId: string,
  update: (record: StoredE2eeDeviceRecord) => StoredE2eeDeviceRecord | null,
): Promise<void> {
  await readWriteStore((store) => {
    const read = store.get(userId);
    read.onsuccess = () => {
      const record: StoredE2eeDeviceRecord | undefined = read.result;
      const next = record ? update(record) : null;
      if (next) store.put(next);
    };
  });
}

export async function rememberStoredDeviceEnvelopeSalt(
  userId: string,
  deviceId: string,
  envelopeSalt: string | null,
): Promise<void> {
  await updateStoredE2eeDevice(userId, (record) =>
    record.deviceId === deviceId &&
    (record.envelopeSalt ?? null) !== envelopeSalt
      ? { ...record, envelopeSalt: envelopeSalt ?? undefined }
      : null,
  );
}

export async function markStoredEventContentBound(
  userId: string,
): Promise<void> {
  await updateStoredE2eeDevice(userId, (record) =>
    record.eventContentBound ? null : { ...record, eventContentBound: true },
  );
}

export async function compareAndReplaceStoredRetainedProgress(
  userId: string,
  deviceId: string,
  expected: string | null,
  encrypted: string,
  isCurrent: () => boolean,
): Promise<boolean> {
  if (encrypted.length > 2048)
    throw new Error("Encrypted progress exceeds its limit.");
  let changed = false;
  await updateStoredE2eeDevice(userId, (record) => {
    const stored =
      typeof record.retainedContentProgress === "string"
        ? record.retainedContentProgress
        : null;
    if (
      !isCurrent() ||
      record.userId !== userId ||
      record.deviceId !== deviceId ||
      stored !== expected
    )
      return null;
    changed = true;
    return { ...record, retainedContentProgress: encrypted };
  });
  return changed && isCurrent();
}

/** Sign-out keeps a device key no password envelope is known to hold, since it may be the only copy of the account key. */
export async function listRecoverableE2eeDevices(): Promise<
  StoredE2eeDeviceRecord[]
> {
  const records = await withStore<StoredE2eeDeviceRecord[]>(
    "readonly",
    (store) => store.getAll(),
  );
  return (records ?? []).filter((record) => record.envelopeSalt);
}

/** Sign-out also forgets the bound-content marker of a device key it keeps. */
export async function deleteRecoverableE2eeDevices(): Promise<void> {
  await readWriteStore((store) => {
    const read = store.getAll();
    read.onsuccess = () => {
      const records: StoredE2eeDeviceRecord[] = read.result;
      for (const {
        eventContentBound,
        retainedContentProgress,
        ...record
      } of records) {
        if (record.envelopeSalt) store.delete(record.userId);
        else if (eventContentBound || retainedContentProgress)
          store.put(record);
      }
    };
  });
}
