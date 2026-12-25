import type { Scenario } from "../harness"
import { sealed } from "./calendars"

/** Every request is refused or answered "not configured", so nothing here leaves this machine. */
export const listLookups: Scenario = {
  name: "list-lookups",
  async run(world) {
    const ada = await world.account("ada")
    const lookups: [string, object][] = [
      ["link-preview", { url: "https://example.invalid/" }],
      ["search", { query: "example", source: "igdb" }],
      ["places", { query: "example" }],
      ["places/map", { latitude: 52.1, longitude: 4.5, colorScheme: "dark" }],
      ["where-to-watch", { title: "Example", country: "NL" }],
    ]
    for (const [path, body] of lookups) await ada.post(`/api/lists/${path}`, { body, label: `${path} without access` })
    await world.sql`INSERT INTO list_access(user_id, granted_at) VALUES (${ada.userId}, now())`
    for (const url of ["http://127.0.0.1/", "http://localhost:9/", "http://[::1]/", "http://10.0.0.1/recipe", "http://169.254.169.254/latest", "ftp://example.com/", "javascript:alert(1)", "not a link", " ", "https://missing.invalid/page", "https://www.igdb.com/games/example"]) {
      await ada.post("/api/lists/link-preview", { body: { url }, label: `preview ${url}` })
    }
    await ada.post("/api/lists/search", { body: { query: "example", source: "igdb" }, label: "a site that is not configured" })
    await ada.post("/api/lists/places", { body: { query: "example" }, label: "places without a key" })
    await ada.post("/api/lists/places/map", { body: { latitude: 52.1, longitude: 4.5, colorScheme: "light" }, label: "a map without a key" })
    for (const eventId of ["https://example.com/1", "12a", " 1", "-1"]) await ada.post("/api/riftbound/stores/resolve", { body: { eventId }, label: `event link ${eventId}` })
    await ada.post("/api/riftbound/events", { body: { storeIds: ["00000000-0000-4000-8000-000000000001", "store"], includeRegistrations: false }, label: "a store id that is none" })
  },
}

export const listSharing: Scenario = {
  name: "list-sharing",
  async run(world) {
    const [ada, bob, eve] = [await world.account("ada"), await world.account("bob"), await world.account("eve")]
    const key = (name: string) => ({ encryptedKey: sealed(name), encryptionKeyVersion: 2 })
    const share = { id: world.id("share"), ...key("ada") }
    const id = world.id("idea")
    const refused = async (label: string) => {
      await eve.post("/api/lists/items", { body: { id, encryptedContent: sealed("idea"), encryptionKeyVersion: 2 }, label: `${label}: add` })
      await eve.put(`/api/lists/items/${id}`, { body: { encryptedContent: sealed("idea"), encryptionKeyVersion: 2, expectedUpdatedAt: "2020-01-01T00:00:00.000Z" }, label: `${label}: change` })
      await eve.delete(`/api/lists/items/${id}`, { label: `${label}: delete` })
      await eve.post("/api/lists/share/invites", { body: { id: world.id("eve"), sealedKey: sealed("eve") }, label: `${label}: invite` })
      await eve.get(`/api/lists/invites/${world.id("first")}`, { label: `${label}: read an invite` })
      await eve.post(`/api/lists/invites/${world.id("first")}/accept`, { body: key("eve"), label: `${label}: accept` })
      await eve.put("/api/lists/share/settings", { body: { encryptedSettings: sealed("eve"), expectedEncryptedSettings: null }, label: `${label}: sections` })
      await eve.post("/api/lists/share/end", { label: `${label}: stop` })
      await eve.delete("/api/lists/share", { label: `${label}: leave` })
    }
    await refused("without access")
    await eve.post("/api/lists/share", { body: { ...share, id: world.id("eve") }, label: "without access: share" })
    for (const user of [ada, bob, eve]) await world.sql`INSERT INTO list_access(user_id, granted_at) VALUES (${user.userId}, now())`

    const idea = { id, encryptedContent: sealed("idea"), encryptionKeyVersion: 2 }
    const own = await ada.post("/api/lists/items", { body: idea, label: "an own idea" })
    await ada.post("/api/lists/share", { body: share, label: "share" })
    await ada.post("/api/lists/share", { body: { ...share, id: world.id("second") }, label: "share twice" })
    await ada.delete("/api/lists/share", { label: "leave before stopping" })
    await refused("not a member")
    await ada.post("/api/lists/share/invites", { body: { id: world.id("first"), sealedKey: sealed("first") }, label: "invite" })
    await ada.post("/api/lists/share/invites", { body: { id: world.id("next"), sealedKey: sealed("next") }, label: "replace the invite" })
    await bob.get(`/api/lists/invites/${world.id("first")}`, { label: "a replaced invite" })
    await bob.post(`/api/lists/invites/${world.id("first")}/accept`, { body: key("bob"), label: "accept a replaced invite" })
    await world.sql`UPDATE list_share_invite SET expires_at = now() - interval '1 minute' WHERE id = ${world.id("next")}`
    await bob.get(`/api/lists/invites/${world.id("next")}`, { label: "an expired invite" })
    await bob.post(`/api/lists/invites/${world.id("next")}/accept`, { body: key("bob"), label: "accept an expired invite" })
    await ada.post("/api/lists/sync", { body: { known: [] }, label: "sync past the expired invite" })
    await ada.post("/api/lists/share/invites", { body: { id: world.id("last"), sealedKey: sealed("last") }, label: "invite again" })
    await bob.post(`/api/lists/invites/${world.id("last")}/accept`, { body: key("bob"), label: "accept" })
    await eve.post(`/api/lists/invites/${world.id("last")}/accept`, { body: key("eve"), label: "a used invite" })
    await ada.post("/api/lists/share/invites", { body: { id: world.id("full"), sealedKey: sealed("full") }, label: "invite to a full list" })

    const path = `/api/lists/items/${id}`
    const at = (answer: { body?: { updatedAt?: string } }) => answer.body?.updatedAt ?? "2020-01-01T00:00:00.000Z"
    const moved = await ada.put(path, { body: { encryptedContent: sealed("moved"), encryptionKeyVersion: 2, shareId: share.id, expectedUpdatedAt: at(own) }, label: "move an idea into the list" })
    await ada.put(path, { body: { encryptedContent: sealed("moved"), encryptionKeyVersion: 2, shareId: world.id("unknown"), expectedUpdatedAt: at(moved) }, label: "move it to an unknown list" })
    const changed = await bob.put(path, { body: { encryptedContent: sealed("by bob"), encryptionKeyVersion: 2, shareId: share.id, expectedUpdatedAt: at(moved) }, label: "the other member changes it" })
    await bob.put(path, { body: { encryptedContent: sealed("taken"), encryptionKeyVersion: 2, expectedUpdatedAt: at(changed) }, label: "the other member takes it out" })
    await bob.post("/api/lists/items", { body: { ...idea, id: world.id("stray"), shareId: world.id("unknown") }, label: "an idea for an unknown list" })
    await eve.post("/api/lists/items", { body: { ...idea, id: world.id("stray"), shareId: share.id }, label: "an idea for someone else's list" })
    await ada.post("/api/lists/sync", { body: { known: [{ id, updatedAt: at(changed) }, { id: world.id("gone"), updatedAt: at(changed) }] }, label: "sync a gone idea" })
    await ada.post("/api/lists/share/end", { label: "stop" })
    await bob.post("/api/lists/share/end", { label: "stop again" })
    await bob.put(path, { body: { encryptedContent: sealed("late"), encryptionKeyVersion: 2, shareId: share.id, expectedUpdatedAt: at(changed) }, label: "change a frozen idea" })
    await bob.delete(path, { label: "delete a frozen idea" })
    await bob.put("/api/lists/share/settings", { body: { encryptedSettings: sealed("late"), expectedEncryptedSettings: null }, label: "sections of a frozen list" })
    await bob.delete("/api/lists/share", { label: "leave" })
    await bob.post("/api/lists/share", { body: { ...share, id: world.id("own"), ...key("bob") }, label: "share an own list after leaving" })
    await ada.delete("/api/lists/share", { label: "leave last" })
    await ada.post("/api/lists/sync", { body: { known: [] }, label: "after leaving" })
  },
}
