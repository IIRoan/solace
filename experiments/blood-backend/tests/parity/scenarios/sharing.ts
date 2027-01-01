import type { Scenario } from "../harness"
import { planner, sealed } from "./calendars"

export const subscriptions: Scenario = {
  name: "subscriptions",
  async run(world) {
    const { user: ada, calendarId } = await planner(world)
    const { user: bob } = await planner(world, "bob")
    const sub = { id: world.id("feed"), url: "http://127.0.0.1:9/feed.ics", encryptedName: sealed("feed"), encryptedUrl: sealed("url"), encryptionKeyVersion: 2, color: "teal" }
    await ada.get("/api/subscriptions", { label: "no feeds" })
    await ada.post("/api/subscriptions", { body: sub, label: "a private address" })
    await ada.post("/api/subscriptions", { body: { ...sub, url: "ftp://example.com/feed.ics" }, label: "another protocol" })
    await ada.post("/api/subscriptions", { body: { ...sub, url: "https://missing.invalid/feed.ics" }, label: "an address that does not resolve" })
    const row = (name: string, extra = {}) => ({ id: world.id(name), externalId: `ext-${name}`, encryptedContent: sealed(name), encryptionKeyVersion: 2, allDay: false, start: "2026-07-01T08:00:00.000Z", end: "2026-07-01T09:00:00.000Z", timezone: "Europe/Amsterdam", ...extra })
    await ada.post("/api/subscriptions/import-ics", { body: { calendarId, encryptedEvents: [row("one"), row("series", { recurrence: JSON.stringify({ frequency: "daily", interval: 1, count: 3 }), excludedDates: ["2026-07-02T08:00:00.000Z"] })] }, label: "import" })
    await ada.post("/api/subscriptions/import-ics", { body: { calendarId, skipExisting: true, encryptedEvents: [row("one")] }, label: "import what is there" })
    await bob.post("/api/subscriptions/import-ics", { body: { calendarId, encryptedEvents: [row("two")] }, label: "into someone else's calendar" })
    await ada.get("/api/events?start=2026-06-30T00:00:00.000Z&end=2026-07-10T00:00:00.000Z", { label: "imported events" })
    await ada.put(`/api/subscriptions/${sub.id}`, { body: { isActive: false }, label: "pause an unknown feed" })
    await ada.post(`/api/subscriptions/${sub.id}/sync`, { body: {}, label: "sync an unknown feed" })
    await ada.delete(`/api/subscriptions/${sub.id}`, { label: "delete an unknown feed" })
    const moved = { seriesExternalId: "ext-series", occurrenceDate: "2026-07-03T08:00:00.000Z", start: "2026-07-03T12:00:00.000Z", end: "2026-07-03T13:00:00.000Z" }
    const guests = [{ email: "Olga@Example.com", displayName: "Olga", role: "organizer", status: "accepted" }, { email: "guest@example.com" }]
    await ada.post("/api/subscriptions/import-ics", { body: { calendarId, encryptedEvents: [row("moved", moved), row("guests", { participants: guests, allDay: true }), row("twice"), row("twice", { id: world.id("again") })] }, label: "an override of a stored series, guests and a repeat" })
    await ada.post("/api/subscriptions/import-ics", { body: { calendarId, skipExisting: false, encryptedEvents: [row("orphan", { ...moved, seriesExternalId: "ext-nowhere" })] }, label: "an override without its series" })
    await ada.get("/api/events?start=2026-06-30T00:00:00.000Z&end=2026-07-10T00:00:00.000Z", { label: "after the second import" })
    const work = await ada.post("/api/calendars", { body: { encryptedName: sealed("work"), color: "teal", encryptionKeyVersion: 1 }, label: "a second calendar" })
    await ada.post("/api/subscriptions/import-ics", { body: { calendarId: String(work.body.id), encryptedEvents: [row("copy", { externalId: "ext-one" })] }, label: "the same entry in another calendar" })
    await ada.get("/api/events/invitations/by-external-id?externalId=ext-one", { label: "the first of two copies" })
    const late = "9999-12-31T23:59:59.999Z"
    for (const [what, extra] of Object.entries({ end: { end: late }, "excluded date": { excludedDates: [late] }, "lost occurrence": { end: late, seriesExternalId: "ext-nowhere", occurrenceDate: late }, "occurrence date": { ...moved, occurrenceDate: late } }))
      await ada.post("/api/subscriptions/import-ics", { body: { calendarId, encryptedEvents: [row(`late ${what}`, extra)] }, label: `the last hours of the year 9999: ${what}` })

    const at = world.at(-60)
    const feed = async (name: string, url: string, encryptedUrl: string | null, userId = ada.userId) => {
      const [id, calendar] = [world.id(name), world.id(`${name}-calendar`)]
      await world.sql`INSERT INTO calendar(id, name, color, kind, is_sync_only, user_id, created_at, updated_at) VALUES (${calendar}, 'Readable', 'blue', 'subscribed', true, ${userId}, ${at}::timestamptz, ${at}::timestamptz)`
      await world.sql`INSERT INTO calendar_subscription(id, name, url, encrypted_url, user_id, calendar_id, created_at, updated_at) VALUES (${id}, 'Readable', ${url}, ${encryptedUrl}, ${userId}, ${calendar}, ${at}::timestamptz, ${at}::timestamptz)`
      await world.sql`INSERT INTO calendar_event(id, title, start, "end", timezone, is_synced, external_id, subscription_id, user_id, calendar_id, created_at, updated_at) VALUES (${world.id(`${name}-event`)}, 'Synthetic', '2026-07-01T08:00Z', '2026-07-01T09:00Z', 'UTC', true, 'feed-event', ${id}, ${userId}, ${calendar}, ${at}::timestamptz, ${at}::timestamptz)`
      return `/api/subscriptions/${id}`
    }
    const readable = await feed("readable", "http://127.0.0.1:9/feed.ics", null)
    await ada.get("/api/subscriptions", { label: "a readable feed" })
    await ada.post(`${readable}/sync`, { label: "sync a private address" })
    await bob.post(`${readable}/sync`, { label: "sync someone else's feed" })
    await bob.put(readable, { body: { isActive: false }, label: "pause someone else's feed" })
    await bob.delete(readable, { label: "delete someone else's feed" })
    await ada.put(readable, { body: { encryptedName: sealed("name"), encryptionKeyVersion: 2, expectedNameRevision: "stale" }, label: "seal over a stale name" })
    const [listed] = (await ada.get("/api/subscriptions", { label: "after a failed sync" })).body ?? []
    await ada.put(readable, { body: { encryptedName: sealed("name"), encryptionKeyVersion: 2, expectedNameRevision: listed?.nameRevision }, label: "seal the name" })
    await ada.put(readable, { body: { encryptedUrl: sealed("url"), color: "rose", isActive: false, syncIntervalMinutes: 60 }, label: "seal the URL, recolour, pause and slow down" })
    await ada.put(readable, { body: {}, label: "change nothing" })
    await ada.post(`${readable}/sync`, { label: "sync a sealed feed without its URL" })
    await ada.post(`${readable}/sync`, { body: { url: "https://missing.invalid/feed.ics" }, label: "sync a sealed feed" })
    await ada.delete(readable, { label: "keep the events" })
    const second = await feed("second", "sealed:second", sealed("url"))
    await ada.get("/api/subscriptions", { label: "the second feed" })
    await ada.delete(`${second}?deleteEvents=true`, { label: "delete the events too" })
    await ada.get("/api/subscriptions", { label: "no feeds left" })
    await ada.get("/api/calendars", { label: "calendars after the feeds" })
  },
}

export const lists: Scenario = {
  name: "lists",
  async run(world) {
    const ada = await world.account("ada")
    const bob = await world.account("bob")
    await ada.get("/api/lists/access", { label: "no access" })
    await ada.post("/api/lists/sync", { body: { known: [] }, label: "sync without access" })
    for (const user of [ada, bob]) await world.sql`INSERT INTO list_access(user_id, granted_at) VALUES (${user.userId}, now())`
    await ada.get("/api/lists/access", { label: "access" })
    const idea = { id: world.id("idea"), encryptedContent: sealed("idea"), encryptionKeyVersion: 2 }
    const made = await ada.post("/api/lists/items", { body: idea, label: "an idea" })
    await ada.post("/api/lists/items", { body: idea, label: "the same idea" })
    const path = `/api/lists/items/${idea.id}`
    await ada.put(path, { body: { encryptedContent: sealed("idea 2"), encryptionKeyVersion: 2, expectedUpdatedAt: "2020-01-01T00:00:00.000Z" }, label: "over a stale copy" })
    const changed = await ada.put(path, { body: { encryptedContent: sealed("idea 2"), encryptionKeyVersion: 2, expectedUpdatedAt: made.body?.updatedAt ?? made.body?.item?.updatedAt }, label: "change the idea" })
    await bob.put(path, { body: { encryptedContent: sealed("x"), encryptionKeyVersion: 2, expectedUpdatedAt: changed.body?.updatedAt ?? "2020-01-01T00:00:00.000Z" }, label: "someone else's idea" })
    await ada.post("/api/lists/sync", { body: { known: [] }, label: "sync everything" })
    await ada.post("/api/lists/sync", { body: { known: [{ id: idea.id, updatedAt: changed.body?.updatedAt ?? "2020-01-01T00:00:00.000Z" }] }, label: "sync what is known" })
    await ada.post("/api/lists/share", { body: { id: world.id("share"), encryptedKey: sealed("key"), encryptionKeyVersion: 2 }, label: "share" })
    await ada.post("/api/lists/share/invites", { body: { id: world.id("invite"), sealedKey: sealed("invite") }, label: "invite" })
    await bob.get(`/api/lists/invites/${world.id("invite")}`, { label: "open the invite" })
    await ada.post(`/api/lists/invites/${world.id("invite")}/accept`, { body: { encryptedKey: sealed("own"), encryptionKeyVersion: 2 }, label: "accept the own invite" })
    await bob.post(`/api/lists/invites/${world.id("invite")}/accept`, { body: { encryptedKey: sealed("bob"), encryptionKeyVersion: 2 }, label: "accept" })
    await bob.post(`/api/lists/invites/${world.id("invite")}/accept`, { body: { encryptedKey: sealed("bob"), encryptionKeyVersion: 2 }, label: "accept twice" })
    await ada.put("/api/lists/share/settings", { body: { encryptedSettings: sealed("settings"), expectedEncryptedSettings: null }, label: "shared sections" })
    await bob.put("/api/lists/share/settings", { body: { encryptedSettings: sealed("other"), expectedEncryptedSettings: null }, label: "stale shared sections" })
    await bob.post("/api/lists/items", { body: { ...idea, id: world.id("shared"), shareId: world.id("share") }, label: "a shared idea" })
    await ada.post("/api/lists/sync", { body: { known: [] }, label: "the shared board" })
    await bob.post("/api/lists/share/end", { label: "stop sharing" })
    await ada.post("/api/lists/items", { body: { ...idea, id: world.id("late"), shareId: world.id("share") }, label: "an idea for a frozen list" })
    await ada.delete("/api/lists/share", { label: "leave" })
    await bob.delete("/api/lists/share", { label: "leave last" })
    await ada.delete(path, { label: "delete the idea" })
    await ada.delete(path, { label: "delete it again" })
  },
}

export const mail: Scenario = {
  name: "mail",
  async run(world) {
    const ada = await world.account("ada")
    await ada.get("/api/mail/config")
    await ada.get("/api/mail/account", { label: "no mailbox" })
    await ada.get("/api/mail/account/vault-backup", { label: "no vault" })
    await ada.get("/api/mail/trust", { label: "no trust" })
    await ada.put("/api/mail/trust", { body: { encryptedTrust: sealed("trust"), expectedEncryptedTrust: null, records: [{ recordId: world.id("record"), encryptedRecord: sealed("record") }] }, label: "first trust" })
    await ada.put("/api/mail/trust", { body: { encryptedTrust: sealed("trust 2"), expectedEncryptedTrust: sealed("stale"), records: [] }, label: "stale trust" })
    await ada.get("/api/mail/trust", { label: "stored trust" })
    await ada.post("/api/mail/trust/record", { body: { recordId: world.id("record") }, label: "one record" })
    await ada.post("/api/mail/trust/record", { body: { recordId: world.id("other") }, label: "an unknown record" })
    await ada.get("/api/mail/oauth/access-token", { label: "a token without a mailbox" })
    await ada.get("/api/mail/keys/nobody@solace.test", { label: "an unknown key" })
    await ada.get("/api/mail/sync?accountId=unknown", { label: "sync without a mailbox" })
    await world.guest().get("/api/internal/stalwart/admin-access", { label: "admin access" })
    await world.guest().post("/api/internal/stalwart/webhook", { raw: "{}", headers: { "content-type": "application/json" }, label: "an unsigned webhook" })
    await world.guest().get("/api/health/mail-jmap", { label: "mail health" })
    await world.guest().post("/api/mail/jmap/jmap", { raw: "{}", headers: { "content-type": "application/json" }, label: "the proxy without a token" })
    await world.guest().get("/api/mail/jmap/admin", { label: "a path the proxy refuses" })
  },
}
