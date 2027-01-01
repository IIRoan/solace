import type { Scenario } from "../harness"

export const categories: Scenario = {
  name: "categories",
  async run(world) {
    const ada = await world.account("ada")
    await ada.post("/api/categories", { body: { color: "blue", encryptedName: "x".repeat(4_400_000) }, label: "just under the body limit" })
    await ada.post("/api/categories", { body: { color: "blue", encryptedName: "x".repeat(4_600_000) }, label: "just over the body limit" })
    const bob = await world.account("bob")
    const made = await ada.post("/api/categories", { body: { color: "blue", encryptedName: "sealed-work", blindIndexTokens: ["t1"], encryptionKeyVersion: 1 } })
    await ada.post("/api/categories", { body: { color: "#12ab9f", encryptedName: "sealed-home" }, label: "a hex colour" })
    await ada.post("/api/categories", { body: { color: "blue", encryptedName: "sealed-work", encryptionKeyVersion: 1 }, label: "the same again" })
    const path = `/api/categories/${String(made.body.id)}`
    await ada.put(path, { body: { color: "rose" }, label: "recolour" })
    await ada.put(path, { body: { encryptedName: "sealed-new", encryptionKeyVersion: 2 }, label: "rename" })
    await ada.put(path, { body: {}, label: "change nothing" })
    await bob.put(path, { body: { color: "rose" }, label: "someone else's category" })
    await bob.delete(path, { label: "delete someone else's category" })
    await ada.get("/api/categories")
    await ada.delete(path, { label: "delete" })
    await ada.delete(path, { label: "delete again" })
    await ada.get("/api/categories", { label: "after deleting" })
  },
}
