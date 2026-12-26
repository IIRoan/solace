import { expect, it, jest } from "@jest/globals";

const mockDisk = new Map<string, { id: string }>();

jest.mock("@/lib/idb-store", () => ({
  createIdbStore: () => ({
    withStore: async (_mode: string, run: (store: unknown) => { result: unknown }) => {
      let done = () => {};
      const request = (result: unknown) => ({ result, addEventListener: (_type: string, listener: () => void) => (done = listener) });
      const { result } = run({
        put: (item: { id: string }) => mockDisk.set(item.id, item),
        delete: (id: string) => mockDisk.delete(id),
        getAll: () => request([...mockDisk.values()]),
        getAllKeys: () => request([...mockDisk.keys()]),
      });
      done();
      return result;
    },
  }),
}));

import { sealedListStore } from "@/lib/lists-sealed-store";

const idea = (id: string, encryptedContent = "sealed") => ({
  id,
  shareId: null,
  encryptedContent,
  encryptionKeyVersion: 1,
  createdAt: "2026-12-06T12:00:00.000Z",
  updatedAt: "2026-12-06T12:00:00.000Z",
});

it("keeps ideas as the server sealed them and forgets those gone from the board", async () => {
  await sealedListStore.keep(["a", "b"], [idea("a"), idea("b")]);
  await sealedListStore.keep(["b", "c"], [idea("b", "sealed again"), idea("c")]);
  expect(await sealedListStore.read()).toEqual([idea("b", "sealed again"), idea("c")]);
});
