export function createIdbStore(
  name: string,
  version: number,
  stores: Record<string, string>,
  storeName: string,
  openError: string,
) {
  async function openDatabase(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === "undefined") {
      return null;
    }

    return new Promise((resolve, reject) => {
      const request = indexedDB.open(name, version);

      request.onupgradeneeded = () => {
        const database = request.result;
        for (const [store, keyPath] of Object.entries(stores)) {
          if (!database.objectStoreNames.contains(store)) {
            database.createObjectStore(store, { keyPath });
          }
        }
      };

      request.onsuccess = () => {
        const database = request.result;
        // Lets a sign-out in another tab delete this database as soon as the running transaction ends.
        database.onversionchange = () => database.close();
        resolve(database);
      };
      request.onerror = () => reject(request.error ?? new Error(openError));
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
        const transaction = database.transaction(storeName, mode);
        let result: T | null = null;
        transaction.oncomplete = () => resolve(result);
        const failed = () =>
          reject(
            transaction.error ?? new Error("IndexedDB transaction failed"),
          );
        transaction.onerror = failed;
        transaction.onabort = failed;
        const request = callback(transaction.objectStore(storeName));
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

  return { openDatabase, withStore };
}
