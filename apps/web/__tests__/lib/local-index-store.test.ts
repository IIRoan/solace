import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { BrowserSearchIndexStore, type SearchShardRecord } from "@/lib/search/local-index-store";

const rows = new Map<string, SearchShardRecord>();

/** One object store whose requests answer in order and whose transaction can be aborted. */
function openFakeDatabase() {
  const transaction = () => {
    const events: Record<string, (() => void) | null> = { oncomplete: null, onabort: null, onerror: null };
    let aborted = false;
    const request = (work: () => unknown) => {
      const pending: { result?: unknown; onsuccess?: () => void } = {};
      queueMicrotask(() => {
        pending.result = work();
        pending.onsuccess?.();
      });
      return pending;
    };
    setTimeout(() => events[aborted ? "onabort" : "oncomplete"]?.());
    return Object.assign(events, {
      abort: () => { aborted = true; },
      objectStore: () => ({
        get: (id: string) => request(() => rows.get(id)),
        put: (record: SearchShardRecord) => request(() => rows.set(record.id, record)),
      }),
    });
  };
  const opening: { result: unknown; onsuccess?: () => void } = { result: { transaction, close: () => undefined } };
  queueMicrotask(() => opening.onsuccess?.());
  return opening;
}

const record = (revision: string, accountId = "account-1"): SearchShardRecord => ({
  id: "title-index",
  source: "title",
  accountId,
  revision,
  sealed: new Uint8Array([1, 2, 3]),
});

describe("BrowserSearchIndexStore", () => {
  beforeEach(() => {
    rows.clear();
    Object.defineProperty(globalThis, "indexedDB", { value: { open: openFakeDatabase }, configurable: true });
  });
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "indexedDB");
  });

  it("replaces only the index a tab has read", async () => {
    const store = new BrowserSearchIndexStore();
    await store.put(record("first"));
    await store.put(record("second"), "first");
    await expect(store.get("title-index")).resolves.toEqual(record("second"));

    await expect(store.put(record("late"), "first")).rejects.toThrow("Private search index changed.");
    await expect(store.put(record("other", "account-2"), "second")).rejects.toThrow("Private search index changed.");
    await expect(store.get("title-index")).resolves.toEqual(record("second"));
  });
});
