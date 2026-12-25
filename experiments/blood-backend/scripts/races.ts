// Lets many requests compete for the same rows on both backends: what must hold afterwards, and how the losers are answered.
// usage: races.ts [--backend blood-release] [--rounds 5] [--at-once 24] [--only text] [--json file]; exits 1 when Blood breaks a rule the reference keeps.
import { writeFileSync } from "node:fs"
import { parseArgs } from "node:util"
import { type World, authKey } from "../tests/parity/harness"
import { envelope, enrolled, wrapped } from "../tests/parity/scenarios/account"
import { event, planner, sealed } from "../tests/parity/scenarios/calendars"
import { inLanes, worldsOf } from "./lanes"

const { values } = parseArgs({ options: { backend: { type: "string", default: "blood-release" }, rounds: { type: "string", default: "5" }, "at-once": { type: "string", default: "24" }, only: { type: "string", default: "" }, json: { type: "string" } } })
const crowd = Number(values["at-once"])

type Statuses = number[]
interface Race {
  readonly rule: string
  /** Runs once in an empty database; answers what was sent back and whether the rule held. */
  readonly run: (world: World) => Promise<{ statuses: Statuses; holds: boolean; seen: string }>
}
const all = async (count: number, send: (i: number) => Promise<{ status: number }>) => (await Promise.all(Array.from({ length: count }, (_, i) => send(i)))).map((a) => a.status)
const won = (statuses: Statuses) => statuses.filter((s) => s < 400).length
const count = async (world: World, table: string, where = "true") => Number((await world.sql.unsafe(`SELECT count(*) AS n FROM ${table} WHERE ${where}`))[0].n)
const broken = (statuses: Statuses) => statuses.filter((s) => s >= 500).length
const listed = async (world: World, ...names: string[]) => {
  const users = await Promise.all(names.map((name) => world.account(name)))
  for (const user of users) await world.sql`INSERT INTO list_access(user_id, granted_at) VALUES (${user.userId}, now())`
  return users
}

/** Sends every edit of every row at once; an edit that was accepted must still be there afterwards. */
async function edited(world: World, user: Awaited<ReturnType<World["account"]>>, table: string, rows: readonly { path: string; id: string }[], edits: readonly { body: object; stays: string }[]) {
  const answers = await Promise.all(rows.flatMap((row) => edits.map(async (edit) => ({ row, edit, status: (await user.put(row.path, { body: edit.body })).status }))))
  const statuses = answers.map((a) => a.status)
  let lost = 0
  for (const { row, edit, status } of answers) if (status === 200 && (await count(world, table, `id = '${row.id}' AND ${edit.stays}`)) === 0) lost++
  return { statuses, holds: lost === 0 && broken(statuses) === 0, seen: `${lost} edits lost` }
}
/** A mailed invitation to `guest`, as a client posts it. */
const invitation = (guest: string) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//EN", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:dinner@example.com", "DTSTAMP:20990101T000000Z", "DTSTART:20990601T090000Z", "DTEND:20990601T100000Z", "SUMMARY:Dinner", "ORGANIZER;CN=Olive:mailto:olive@example.com", `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${guest}`, "END:VEVENT", "END:VCALENDAR"].join("\r\n")
const KEPT = "every accepted edit is kept"
const made = async (user: Awaited<ReturnType<World["account"]>>, kind: "calendars" | "categories", amount: number) =>
  Promise.all(
    Array.from({ length: amount }, async (_, i) => {
      const id = String((await user.post(`/api/${kind}`, { body: { encryptedName: sealed(`old ${i}`), color: "blue", encryptionKeyVersion: 1 } })).body.id)
      return { id, path: `/api/${kind}/${id}` }
    }),
  )
const RENAMED = { body: { encryptedName: sealed("new"), encryptionKeyVersion: 1 }, stays: `encrypted_name = '${sealed("new")}'` }
const RECOLOURED = { body: { color: "red" }, stays: "color = 'red'" }

const RACES: Record<string, Race> = {
  "a category renamed and recoloured at once": {
    rule: KEPT,
    async run(world) {
      const { user } = await planner(world)
      return edited(world, user, "event_category", await made(user, "categories", crowd >> 1), [RENAMED, RECOLOURED])
    },
  },
  "a calendar renamed, recoloured and hidden at once": {
    rule: KEPT,
    async run(world) {
      const { user } = await planner(world)
      return edited(world, user, "calendar", await made(user, "calendars", crowd >> 1), [RENAMED, RECOLOURED, { body: { isVisible: false }, stays: "NOT is_visible" }])
    },
  },
  "a feed paused, slowed down and resealed at once": {
    rule: KEPT,
    async run(world) {
      const { user, calendarId } = await planner(world)
      const rows = Array.from({ length: crowd >> 1 }, (_, i) => world.id(`feed ${i}`))
      for (const id of rows) await world.sql`INSERT INTO calendar_subscription(id, name, url, encrypted_url, user_id, calendar_id, updated_at) VALUES (${id}, '', ${`sealed:${id}`}, ${sealed("old")}, ${user.userId}, ${calendarId}, now())`
      const edits = [
        { body: { isActive: false }, stays: "NOT is_active" },
        { body: { syncIntervalMinutes: 120 }, stays: "sync_interval_minutes = 120" },
        { body: { encryptedUrl: sealed("new") }, stays: `encrypted_url = '${sealed("new")}'` },
      ]
      return edited(world, user, "calendar_subscription", rows.map((id) => ({ id, path: `/api/subscriptions/${id}` })), edits)
    },
  },
  "an event moved in time, recoloured and given a reminder at once": {
    rule: KEPT,
    async run(world) {
      const { user, calendarId } = await planner(world)
      const rows = await Promise.all(Array.from({ length: crowd >> 1 }, async (_, i) => String((await user.post("/api/events", { body: event(world, calendarId, `edited ${i}`) })).body.id)))
      const edits = [
        { body: { start: "2026-06-01T07:00:00.000Z" }, stays: "start = '2026-06-01 07:00:00'" },
        RECOLOURED,
        { body: { reminder: 25 }, stays: "reminder = 25" },
      ]
      return edited(world, user, "calendar_event", rows.map((id) => ({ id, path: `/api/events/${id}` })), edits)
    },
  },
  "an event with a reminder moved from many devices": {
    rule: "one reminder is left, and it fits the event",
    async run(world) {
      const { user, calendarId } = await planner(world)
      const id = String((await user.post("/api/events", { body: event(world, calendarId, "moved", { start: "2099-06-01T09:00:00.000Z", end: "2099-06-01T12:00:00.000Z", reminder: 30 }) })).body.id)
      const statuses = await all(12, (i) =>
        i % 4 === 3
          ? user.put(`/api/notifications/event/${id}`, { body: { notifications: [{ notificationType: "email", minutesBefore: i, isEnabled: true }] } })
          : user.put(`/api/events/${id}`, { body: { start: `2099-06-01T${String(i % 9).padStart(2, "0")}:00:00.000Z` } }),
      )
      const rows = await count(world, "event_notification")
      const astray = await count(world, "event_notification n JOIN calendar_event e ON e.id = n.event_id", "n.notification_time <> e.start - n.minutes_before * interval '1 minute'")
      return { statuses, holds: rows === 1 && astray === 0 && broken(statuses) === 0, seen: `${rows} reminders, ${astray} at a wrong time` }
    },
  },
  "one mailed invitation opened on many devices": {
    rule: "one copy in one hidden calendar",
    async run(world) {
      const ada = await world.account("ada")
      const statuses = await all(crowd >> 1, () => ada.post("/api/events/invitations/import-ics", { body: { icsContent: invitation(ada.email) } }))
      const [copies, calendars] = [await count(world, "calendar_event"), await count(world, "calendar")]
      return { statuses, holds: copies === 1 && calendars === 1 && broken(statuses) === 0, seen: `${copies} copies, ${calendars} calendars` }
    },
  },
  "an invitation accepted and declined at once": {
    rule: "it is shown and accepted, or hidden, empty and declined",
    async run(world) {
      const { user } = await planner(world)
      await user.post("/api/events/invitations/import-ics", { body: { icsContent: invitation(user.email) } })
      const id = (await user.get("/api/events/invitations/by-external-id?externalId=dinner%40example.com")).body.event.id
      const statuses = await all(crowd >> 1, (i) => user.post(`/api/events/${id}/rsvp`, { body: { status: i % 2 ? "accepted" : "declined" } }))
      const whole = await count(world, `calendar_event e JOIN calendar c ON c.id = e.calendar_id JOIN event_participant p ON p.event_id = e.id AND p.email = '${user.email}'`, "(p.status = 'accepted') = c.is_visible AND (p.status = 'accepted' OR e.title = '')")
      return { statuses, holds: whole === 1 && broken(statuses) === 0, seen: whole === 1 ? "one answer" : "half of each answer" }
    },
  },
  "settings changed in four places at once": {
    rule: KEPT,
    async run(world) {
      const { user } = await planner(world)
      await user.put("/api/settings", { body: { timezone: "UTC" } })
      const [row] = await world.sql`SELECT id FROM user_settings WHERE user_id = ${user.userId}`
      const edits = [
        { body: { timezone: "Asia/Tokyo" }, stays: "timezone = 'Asia/Tokyo'" },
        { body: { timeFormat: "12h" }, stays: `"timeFormat" = '12h'` },
        { body: { emailNotifications: false }, stays: `NOT "emailNotifications"` },
        { body: { pushNotifications: false }, stays: "NOT push_notifications" },
      ]
      return edited(world, user, "user_settings", Array.from({ length: crowd >> 2 }, () => ({ id: String(row.id), path: "/api/settings" })), edits)
    },
  },
  "the last calendars deleted at once": {
    rule: "one calendar stays, and it is the default",
    async run(world) {
      const { user, calendarId } = await planner(world)
      const others = await made(user, "calendars", 5)
      const statuses = await all(6, (i) => user.delete(`/api/calendars/${i === 5 ? calendarId : others[i]?.id}`))
      const [left, defaults] = [await count(world, "calendar"), await count(world, "calendar", "is_default")]
      return { statuses, holds: left === 1 && defaults === 1 && broken(statuses) === 0, seen: `${left} left, ${defaults} defaults` }
    },
  },
  "sealed settings, all from the same copy": {
    rule: "one write wins and the rest hear 409",
    async run(world) {
      const ada = await world.account("ada")
      await ada.put("/api/settings", { body: { encryptedPreferences: sealed("first"), expectedEncryptedPreferences: null } })
      const statuses = await all(crowd, (i) => ada.put("/api/settings", { body: { encryptedPreferences: sealed(`copy ${i}`), expectedEncryptedPreferences: sealed("first") } }))
      return { statuses, holds: won(statuses) === 1 && statuses.filter((s) => s === 409).length === crowd - 1, seen: `${won(statuses)} won` }
    },
  },
  "one event id created many times": {
    rule: "one row, and no server error",
    async run(world) {
      const { user, calendarId } = await planner(world)
      const statuses = await all(crowd, () => user.post("/api/events", { body: event(world, calendarId, "same") }))
      const rows = await count(world, "calendar_event")
      return { statuses, holds: rows === 1 && broken(statuses) === 0, seen: `${rows} rows, ${won(statuses)} won` }
    },
  },
  "default calendars seeded many times": {
    rule: "one set of defaults",
    async run(world) {
      const ada = await world.account("ada")
      const statuses = await all(crowd, () => ada.post("/api/calendars/defaults", { body: { calendars: [{ encryptedName: sealed("personal"), color: "blue", isDefault: true, encryptionKeyVersion: 1 }] } }))
      const rows = await count(world, "calendar")
      return { statuses, holds: rows === 1 && broken(statuses) === 0, seen: `${rows} calendars` }
    },
  },
  "several calendars made the default": {
    rule: "exactly one default remains",
    async run(world) {
      const { user } = await planner(world)
      const ids = await Promise.all(Array.from({ length: 6 }, async (_, i) => String((await user.post("/api/calendars", { body: { encryptedName: sealed(`${i}`), color: "blue", encryptionKeyVersion: 1 } })).body.id)))
      const statuses = await all(crowd, (i) => user.put(`/api/calendars/${ids[i % ids.length]}`, { body: { isDefault: true } }))
      const defaults = await count(world, "calendar", "is_default")
      return { statuses, holds: defaults === 1 && broken(statuses) === 0, seen: `${defaults} defaults` }
    },
  },
  "one idea changed from the same version": {
    rule: "one change wins",
    async run(world) {
      const [ada] = await listed(world, "ada")
      if (!ada) throw new Error("no account")
      const id = world.id("idea")
      const made = await ada.post("/api/lists/items", { body: { id, encryptedContent: sealed("idea"), encryptionKeyVersion: 2 } })
      const statuses = await all(crowd, (i) => ada.put(`/api/lists/items/${id}`, { body: { encryptedContent: sealed(`${i}`), encryptionKeyVersion: 2, expectedUpdatedAt: made.body.updatedAt } }))
      return { statuses, holds: won(statuses) === 1 && broken(statuses) === 0, seen: `${won(statuses)} won` }
    },
  },
  "one list invitation accepted by two people": {
    rule: "one of them joins, and the list has two members",
    async run(world) {
      const [ada, bob, eve] = await listed(world, "ada", "bob", "eve")
      if (!ada || !bob || !eve) throw new Error("no accounts")
      await ada.post("/api/lists/share", { body: { id: world.id("share"), encryptedKey: sealed("ada"), encryptionKeyVersion: 2 } })
      await ada.post("/api/lists/share/invites", { body: { id: world.id("invite"), sealedKey: sealed("invite") } })
      const statuses = await all(crowd, (i) => (i % 2 ? bob : eve).post(`/api/lists/invites/${world.id("invite")}/accept`, { body: { encryptedKey: sealed("key"), encryptionKeyVersion: 2 } }))
      const members = await count(world, "list_share_member")
      return { statuses, holds: members === 2 && broken(statuses) === 0, seen: `${members} members` }
    },
  },
  "one trashed event restored many times": {
    rule: "it comes back once and leaves the trash",
    async run(world) {
      const { user, calendarId } = await planner(world)
      const made = await user.post("/api/events", { body: event(world, calendarId, "lost") })
      await user.delete(`/api/events/${made.body.id}`)
      const entry = (await user.get("/api/events/trash")).body.events[0].id
      const statuses = await all(crowd, () => user.post(`/api/events/trash/${entry}/restore`))
      const [events, trash] = [await count(world, "calendar_event"), await count(world, "event_trash")]
      return { statuses, holds: events === 1 && trash === 0 && broken(statuses) === 0, seen: `${events} events, ${trash} in the trash` }
    },
  },
  "an event deleted while it is edited": {
    rule: "it is in one place, the calendar or the trash",
    async run(world) {
      const { user, calendarId } = await planner(world)
      const made = await user.post("/api/events", { body: event(world, calendarId, "busy") })
      const statuses = await all(crowd, (i) => (i % 3 === 0 ? user.delete(`/api/events/${made.body.id}`) : user.put(`/api/events/${made.body.id}`, { body: { start: `2026-06-01T${String(i % 9).padStart(2, "0")}:00:00.000Z`, end: "2026-06-01T12:00:00.000Z" } })))
      const [events, trash] = [await count(world, "calendar_event"), await count(world, "event_trash")]
      return { statuses, holds: events === 0 && trash === 1 && broken(statuses) === 0, seen: `${events} events, ${trash} in the trash` }
    },
  },
  "a calendar deleted while events are added": {
    rule: "no event is left without its calendar, and no server error",
    async run(world) {
      const { user } = await planner(world)
      const id = String((await user.post("/api/calendars", { body: { encryptedName: sealed("doomed"), color: "blue", encryptionKeyVersion: 1 } })).body.id)
      const statuses = await all(crowd, (i) => (i === crowd >> 1 ? user.delete(`/api/calendars/${id}`) : user.post("/api/events", { body: event(world, id, `event ${i}`) })))
      const orphans = await count(world, "calendar_event", "NOT EXISTS (SELECT 1 FROM calendar c WHERE c.id = calendar_id)")
      return { statuses, holds: orphans === 0 && broken(statuses) === 0, seen: `${orphans} orphans, ${broken(statuses)} server errors` }
    },
  },
  "a category deleted while events take it": {
    rule: "no event names a category that is gone, and no server error",
    async run(world) {
      const { user, calendarId } = await planner(world)
      const id = String((await user.post("/api/categories", { body: { encryptedName: sealed("doomed"), color: "blue", encryptionKeyVersion: 1 } })).body.id)
      const statuses = await all(crowd, (i) => (i === crowd >> 1 ? user.delete(`/api/categories/${id}`) : user.post("/api/events", { body: event(world, calendarId, `event ${i}`, { categoryId: id }) })))
      const orphans = await count(world, "calendar_event", "category_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM event_category c WHERE c.id = category_id)")
      return { statuses, holds: orphans === 0 && broken(statuses) === 0, seen: `${orphans} orphans, ${broken(statuses)} server errors` }
    },
  },
  "calendars deleted one by one while events land in them": {
    rule: "every request is answered, never with a server error",
    async run(world) {
      const { user } = await planner(world)
      const doomed = await made(user, "calendars", 4)
      const statuses = await all(crowd * 2, (i) => (i % 6 === 5 ? user.delete(doomed[(i / 6) % 4 | 0]?.path ?? "") : user.post("/api/events", { body: event(world, String(doomed[i % 4]?.id), `event ${i}`) })))
      const orphans = await count(world, "calendar_event", "NOT EXISTS (SELECT 1 FROM calendar c WHERE c.id = calendar_id)")
      return { statuses, holds: orphans === 0 && broken(statuses) === 0, seen: `${orphans} orphans, ${broken(statuses)} server errors` }
    },
  },
  "a series split at the same occurrence": {
    rule: "the occurrence exists once",
    async run(world) {
      const { user, calendarId } = await planner(world)
      const made = await user.post("/api/events", { body: event(world, calendarId, "series", { recurrence: JSON.stringify({ frequency: "daily", interval: 1 }) }) })
      const statuses = await all(crowd >> 1, (i) => user.put(`/api/recurring/event/${made.body.id}`, { body: { editScope: "this_and_future", occurrenceDate: "2026-06-05T09:00:00.000Z", newEventId: world.id(`half ${i}`), updates: { start: "2026-06-05T09:00:00.000Z", end: "2026-06-05T10:00:00.000Z", encryptedContent: sealed(`${i}`), encryptionKeyVersion: 2 } } }))
      const listed = (await user.get("/api/events?start=2026-06-05T00:00:00.000Z&end=2026-06-06T00:00:00.000Z")).body.events.length
      return { statuses, holds: listed === 1 && broken(statuses) === 0, seen: `${listed} on that day, ${won(statuses)} won` }
    },
  },
  "a first password envelope stored many times": {
    rule: "one is stored, and everyone is told which",
    async run(world) {
      const ada = await world.account("ada")
      const answers = await Promise.all(Array.from({ length: crowd >> 2 }, (_, i) => ada.put("/api/e2ee/password", { body: { ...envelope(`salt-${i}`, `ada-${i}`), createOnly: true, enrollmentAuthKey: authKey("ada") } })))
      const [statuses, stored] = [answers.map((a) => a.status), JSON.stringify((await ada.get("/api/e2ee/bootstrap")).body)]
      const told = new Set(answers.map((a) => /"kdfSalt":"([^"]+)"/.exec(JSON.stringify(a.body))?.[1] ?? "none"))
      return { statuses, holds: told.size === 1 && stored.includes([...told][0] ?? "none") && broken(statuses) === 0, seen: `${told.size} named` }
    },
  },
  "a password changed from two devices": {
    rule: "one change wins, and its password signs in",
    async run(world) {
      const ada = await enrolled(world, "ada")
      const statuses = await all(4, (i) => ada.post("/api/auth/change-password", { body: { email: ada.email, currentPassword: authKey("ada"), newPassword: authKey(`ada-${i}`), revokeOtherSessions: true, passwordEnvelope: envelope(`salt-${i}`, "ada") } }))
      const working = won(await all(4, (i) => world.guest().post("/api/auth/sign-in/email", { body: { email: ada.email, password: authKey(`ada-${i}`) } })))
      return { statuses, holds: won(statuses) === 1 && working === 1 && broken(statuses) === 0, seen: `${won(statuses)} won, ${working} passwords work` }
    },
  },
  "a recovery kit used many times": {
    rule: "it works once",
    async run(world) {
      const ada = await enrolled(world, "ada")
      const recoveryAuthKey = authKey("kit").replace("solace-ak1:", "rk2:")
      await ada.put("/api/e2ee/recovery-kit", { body: { currentPassword: authKey("ada"), keyVersion: 2, recoveryAuthKey, wrappedAccountKey: wrapped("kit-account"), wrappedSearchKey: wrapped("kit-search") } })
      const statuses = await all(4, (i) => world.guest().post("/api/auth/recovery/complete", { body: { email: ada.email, recoveryAuthKey, newPassword: authKey(`new-${i}`), passwordEnvelope: envelope(`salt-${i}`, "ada") } }))
      return { statuses, holds: won(statuses) === 1 && broken(statuses) === 0, seen: `${won(statuses)} won` }
    },
  },
  "mail trust written from the same copy": {
    rule: "one directory wins, with only its record",
    async run(world) {
      const ada = await world.account("ada")
      const statuses = await all(crowd, (i) => ada.put("/api/mail/trust", { body: { encryptedTrust: sealed(`trust ${i}`), expectedEncryptedTrust: null, records: [{ recordId: world.id(`record ${i}`), encryptedRecord: sealed(`${i}`) }] } }))
      const records = await count(world, "user_mail_trust_record")
      return { statuses, holds: won(statuses) === 1 && records === 1 && broken(statuses) === 0, seen: `${won(statuses)} won, ${records} records` }
    },
  },
  "one push token registered by two accounts": {
    rule: "it belongs to one of them",
    async run(world) {
      const [ada, bob] = [await world.account("ada"), await world.account("bob")]
      const statuses = await all(crowd, (i) => (i % 2 ? ada : bob).put("/api/push/devices", { body: { bundleId: "onl.solace.calendar", environment: "production", platform: "ios", token: "ab".repeat(32) } }))
      const rows = await count(world, "push_device")
      return { statuses, holds: rows === 1 && broken(statuses) === 0, seen: `${rows} rows, ${broken(statuses)} server errors` }
    },
  },
  "a limit of sixty a minute hit by ninety at once": {
    rule: "exactly sixty pass",
    async run(world) {
      await world.sql.unsafe("ALTER TABLE rate_limit DISABLE TRIGGER USER")
      const statuses = await all(90, (i) => world.guest().get(`/api/account/email-availability?email=free${i}@solace.test`))
      await world.sql.unsafe("ALTER TABLE rate_limit ENABLE TRIGGER USER")
      return { statuses, holds: won(statuses) === 60 && broken(statuses) === 0, seen: `${won(statuses)} passed` }
    },
  },
  "an account deleted while it writes": {
    rule: "nothing of it stays",
    async run(world) {
      const { user, calendarId } = await planner(world)
      const statuses = await all(crowd, (i) => (i === crowd >> 1 ? user.delete("/api/account") : user.post("/api/events", { body: event(world, calendarId, `event ${i}`) })))
      const left = (await count(world, '"user"', `id = '${user.userId}'`)) + (await count(world, "calendar_event")) + (await count(world, "calendar"))
      return { statuses, holds: left === 0 && broken(statuses) === 0, seen: `${left} rows left, ${broken(statuses)} server errors` }
    },
  },
}

interface Outcome { rounds: number; held: number; statuses: Record<string, number>; seen: Record<string, number> }
const results: Record<string, { rule: string; rust: Outcome; blood: Outcome }> = {}
const outcome = (): Outcome => ({ rounds: 0, held: 0, statuses: {}, seen: {} })
const jobs = Object.entries(RACES).filter(([name]) => name.includes(values.only)).map(([name, race]) => async (lane: Parameters<Parameters<typeof inLanes>[2][number]>[0]) => {
  const result = (results[name] = { rule: race.rule, rust: outcome(), blood: outcome() })
  for (let round = 0; round < Number(values.rounds); round++) {
    const worlds = worldsOf(lane, `race-${round}`)
    await Promise.all(
      worlds.map(async (world, side) => {
        const mine = side === 0 ? result.rust : result.blood
        await world.clear()
        const { statuses, holds, seen } = await race.run(world)
        mine.rounds++
        if (holds) mine.held++
        mine.seen[seen] = (mine.seen[seen] ?? 0) + 1
        for (const status of statuses) mine.statuses[status] = (mine.statuses[status] ?? 0) + 1
        await world.close()
      }),
    )
  }
})
const started = performance.now()
await inLanes(values.backend, 4, jobs)
const ordered = Object.fromEntries(Object.keys(RACES).filter((name) => results[name]).map((name) => [name, results[name]]))
if (values.json) writeFileSync(values.json, `${JSON.stringify({ date: new Date().toISOString(), rounds: Number(values.rounds), atOnce: crowd, seconds: Math.round((performance.now() - started) / 1000), races: ordered }, null, 1)}\n`)
for (const [name, result] of Object.entries(ordered)) {
  if (!result) continue
  console.log(`${name} — ${result.rule}`)
  for (const [side, o] of [["Rust ", result.rust], ["Blood", result.blood]] as const) console.log(`  ${side} held ${o.held}/${o.rounds}  ${JSON.stringify(o.statuses)}  ${JSON.stringify(o.seen)}`)
}
process.exit(Object.values(results).some((r) => r.rust.held === r.rust.rounds && r.blood.held < r.blood.rounds) ? 1 : 0)
