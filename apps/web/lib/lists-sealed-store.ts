import type { SealedListStore } from "@workspace/calendar-client/use-lists";
import { createIdbStore } from "@/lib/idb-store";

export const SEALED_LISTS_DATABASE_NAME = "solace-lists";
const STORE_NAME = "sealed-ideas";
const { withStore } = createIdbStore(
  SEALED_LISTS_DATABASE_NAME,
  1,
  { [STORE_NAME]: "id" },
  STORE_NAME,
  "Failed to open the Lists store.",
);

/** The board's ideas exactly as the server sealed them; another account's are in no board of this one, so the next save drops them. */
export const sealedListStore: SealedListStore = {
  read: async () => (await withStore("readonly", (store) => store.getAll())) ?? [],
  async keep(ids, changed) {
    const live = new Set<IDBValidKey>(ids);
    // One transaction, so a sign-out's deletion cannot land between the steps.
    await withStore("readwrite", (store) => {
      for (const item of changed) store.put(item);
      const kept = store.getAllKeys();
      kept.addEventListener("success", () => {
        for (const id of kept.result) if (!live.has(id)) store.delete(id);
      });
      return kept;
    });
  },
};
