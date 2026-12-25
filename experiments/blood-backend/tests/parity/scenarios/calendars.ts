import type { Client, Scenario, World } from "../harness"

/** What a client's AES-GCM envelope looks like; nothing but a client could open one. */
export const sealed = (text: string) =>
  JSON.stringify({ version: 1, algorithm: "AES-GCM", iv: Buffer.from("synthetic-iv").toString("base64"), ciphertext: Buffer.from(`only looks sealed: ${text}`.padEnd(40)).toString("base64") })
/** A reminder's title or lead, sealed under the notification key. */
const note = (text: string) => `v1.${"A".repeat(16)}.${Buffer.from(text.padEnd(24)).toString("base64url")}`
/** Recurrence rules are stored as the JSON the clients write. */
const rule = (value: Record<string, unknown>) => JSON.stringify({ interval: 1, ...value })

/** An account with its default calendar; both sides choose the same event ids. */
export async function planner(world: World, name = "ada") {
  const user = await world.account(name)
  const made = await user.post("/api/calendars/defaults", { body: { calendars: [{ encryptedName: sealed("personal"), color: "blue", isDefault: true, encryptionKeyVersion: 1 }] }, label: `default calendar of ${name}` })
  const calendarId = String((made.body.calendars ?? made.body)[0]?.id)
  return { user, calendarId }
}

export function event(world: World, calendarId: string, name: string, extra: Record<string, unknown> = {}) {
  return { id: world.id(name), calendarId, encryptedContent: sealed(name), encryptionKeyVersion: 2, start: "2026-06-01T09:00:00.000Z", end: "2026-06-01T10:00:00.000Z", timezone: "Europe/Amsterdam", ...extra }
}

const list = (user: Client, start: string, end: string, label: string) => user.get(`/api/events?start=${start}&end=${end}`, { label })

export const calendars: Scenario = {
  name: "calendars",
  async run(world) {
    const { user: ada, calendarId } = await planner(world)
    const { user: bob } = await planner(world, "bob")
    await ada.post("/api/calendars/defaults", { body: { calendars: [{ encryptedName: sealed("again"), color: "rose" }] }, label: "defaults twice" })
    const second = await ada.post("/api/calendars", { body: { encryptedName: sealed("work"), color: "#336699", encryptionKeyVersion: 1, blindIndexTokens: ["t"] } })
    const id = String(second.body.id)
    await ada.put(`/api/calendars/${id}`, { body: { color: "teal", isVisible: false }, label: "recolour and hide" })
    await ada.put(`/api/calendars/${id}`, { body: { isDefault: true }, label: "make default" })
    await ada.put(`/api/calendars/${id}`, { body: { encryptedName: sealed("renamed"), encryptionKeyVersion: 2 }, label: "rename" })
    await ada.get("/api/calendars")
    await bob.put(`/api/calendars/${id}`, { body: { color: "rose" }, label: "someone else's calendar" })
    await bob.delete(`/api/calendars/${id}`, { label: "delete someone else's calendar" })
    await ada.post("/api/events", { body: event(world, id, "moved") })
    await ada.delete(`/api/calendars/${id}?action=move_events&targetCalendarId=${calendarId}`, { label: "delete and transfer" })
    await ada.delete(`/api/calendars/${id}`, { label: "delete again" })
    await ada.delete(`/api/calendars/${calendarId}`, { label: "delete the last calendar" })
    await ada.get("/api/calendars", { label: "calendars left" })
    await list(ada, "2026-05-31T00:00:00.000Z", "2026-06-03T00:00:00.000Z", "the moved event")
  },
}

export const events: Scenario = {
  name: "events",
  async run(world) {
    const { user: ada, calendarId } = await planner(world)
    const { user: bob } = await planner(world, "bob")
    const category = await ada.post("/api/categories", { body: { color: "rose", encryptedName: sealed("sport") } })
    const plain = event(world, calendarId, "plain")
    await ada.post("/api/events", { body: plain, label: "create" })
    await ada.post("/api/events", { body: plain, label: "create the same id" })
    await ada.post("/api/events", { body: event(world, calendarId, "rich", { categoryId: category.body.id, reminder: 30, participants: [{ email: "guest@example.com", displayName: "Guest", role: "attendee" }], attributesEncrypted: true, start: "2026-06-02T09:00:00.000Z", end: "2026-06-02T11:00:00.000Z" }), label: "with a category, reminder and guest" })
    await ada.post("/api/events", { body: event(world, calendarId, "whole day", { allDay: true, start: "2026-06-03T00:00:00.000Z", end: "2026-06-04T00:00:00.000Z" }), label: "a whole day" })
    await ada.post("/api/events", { body: event(world, calendarId, "backwards", { end: "2026-06-01T08:00:00.000Z" }), label: "an end before its start" })
    await ada.post("/api/events", { body: event(world, calendarId, "old format", { encryptionKeyVersion: 1 }), label: "content not bound to its id" })
    await ada.post("/api/events", { body: event(world, "unknown", "nowhere"), label: "an unknown calendar" })
    await bob.post("/api/events", { body: event(world, calendarId, "intruder"), label: "someone else's calendar" })
    const path = `/api/events/${plain.id}`
    await ada.get(path, { label: "one event" })
    await bob.get(path, { label: "someone else's event" })
    await ada.put(path, { body: { start: "2026-06-01T12:00:00.000Z", end: "2026-06-01T13:30:00.000Z" }, label: "move" })
    await ada.put(path, { body: { encryptedContent: sealed("edited"), encryptionKeyVersion: 2, categoryId: category.body.id }, label: "edit" })
    await ada.put(path, { body: { end: "2026-05-01T00:00:00.000Z" }, label: "move the end before the start" })
    await bob.put(path, { body: { color: "rose" }, label: "edit someone else's event" })
    await ada.post(`${path}/seal-encryption`, { body: { encryptedContent: sealed("resealed"), encryptionKeyVersion: 2, expectedEncryptedContent: sealed("stale") }, label: "seal over a stale copy" })
    await ada.post(`${path}/seal-encryption`, { body: { encryptedContent: sealed("resealed"), encryptionKeyVersion: 2, expectedEncryptedContent: sealed("edited") }, label: "seal" })
    await list(ada, "2026-05-31T00:00:00.000Z", "2026-06-10T00:00:00.000Z", "a listing")
    await list(ada, "2026-06-10T00:00:00.000Z", "2026-06-01T00:00:00.000Z", "a backwards listing")
    await ada.get("/api/events/search-corpus?limit=50", { label: "the search corpus" })
    await ada.get("/api/events/search?q=plain", { label: "search" })
    await ada.get("/api/categories", { label: "category use" })
    const second = await ada.post("/api/calendars", { body: { encryptedName: sealed("second"), color: "teal" } })
    await ada.post("/api/events/bulk", { body: { action: "move", eventIds: [plain.id], targetCalendarId: second.body.id }, label: "bulk move" })
    await ada.post("/api/events/bulk", { body: { action: "delete", eventIds: [world.id("rich"), "unknown"] }, label: "bulk delete with an unknown id" })
    await ada.post("/api/events/bulk", { body: { action: "delete", eventIds: [world.id("rich")] }, label: "bulk delete" })
    await ada.delete(path, { label: "delete" })
    await ada.delete(path, { label: "delete again" })
    const trash = await ada.get("/api/events/trash")
    await bob.get("/api/events/trash", { label: "someone else's trash" })
    const entries = (trash.body.events ?? trash.body.items ?? trash.body.entries ?? []) as { id: string }[]
    for (const [index, entry] of entries.entries()) {
      await bob.post(`/api/events/trash/${entry.id}/restore`, { label: `restore someone else's ${index}` })
      if (index === 0) await ada.post(`/api/events/trash/${entry.id}/restore`, { label: "restore" })
      else await ada.delete(`/api/events/trash/${entry.id}`, { label: `forget ${index}` })
    }
    await ada.delete("/api/events/trash", { label: "empty the trash" })
    await list(ada, "2026-05-31T00:00:00.000Z", "2026-06-10T00:00:00.000Z", "what is left")
  },
}

export const recurring: Scenario = {
  name: "recurring",
  async run(world) {
    const { user: ada, calendarId } = await planner(world)
    await ada.get("/api/recurring/patterns")
    for (const value of ["FREQ=DAILY", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE", "FREQ=MONTHLY;BYDAY=2TU;COUNT=5", "FREQ=YEARLY;UNTIL=20300101T000000Z", "FREQ=HOURLY", "FREQ=DAILY;INTERVAL=0", "nonsense", "", rule({ frequency: "daily", until: "2026-05-01", note: "kept" }), rule({ until: "nonsense", frequency: "yearly", byMonth: [2] }), { frequency: "weekly", interval: 2, byWeekDay: [1, 3] }, { frequency: "monthly", interval: 1, byMonthDay: [31], count: 4 }, { frequency: "never", interval: 1 }, { frequency: "daily", interval: -1 }]) {
      await ada.post("/api/recurring/validate", { body: { rule: value }, label: `validate ${JSON.stringify(value)}` })
    }
    // Both clock changes of Europe/Amsterdam in 2026 lie inside these series.
    const spring = event(world, calendarId, "spring", { recurrence: rule({ frequency: "daily", count: 6, timezone: "Europe/Amsterdam" }), start: "2026-03-27T08:00:00.000Z", end: "2026-03-27T09:00:00.000Z" })
    const autumn = event(world, calendarId, "autumn", { recurrence: rule({ frequency: "weekly", byWeekDay: [0], count: 4, timezone: "Europe/Amsterdam" }), start: "2026-10-18T00:30:00.000Z", end: "2026-10-18T01:30:00.000Z" })
    const monthly = event(world, calendarId, "month end", { recurrence: rule({ frequency: "monthly", byMonthDay: [31] }), start: "2026-01-31T12:00:00.000Z", end: "2026-01-31T13:00:00.000Z" })
    for (const series of [spring, autumn, monthly]) await ada.post("/api/events", { body: series, label: `create a series from ${series.start}` })
    await list(ada, "2026-03-26T00:00:00.000Z", "2026-04-05T00:00:00.000Z", "over the spring change")
    await list(ada, "2026-10-17T00:00:00.000Z", "2026-11-10T00:00:00.000Z", "over the autumn change")
    await list(ada, "2026-01-01T00:00:00.000Z", "2026-12-31T00:00:00.000Z", "a whole year")
    const path = `/api/recurring/event/${spring.id}`
    await ada.put(path, { body: { editScope: "this_only", occurrenceDate: "2026-03-29T07:00:00.000Z", newEventId: world.id("one"), updates: { encryptedContent: sealed("one"), encryptionKeyVersion: 2, start: "2026-03-29T10:00:00.000Z", end: "2026-03-29T11:00:00.000Z" } }, label: "change one occurrence" })
    await ada.delete(`${path}?deleteScope=this_only&occurrenceDate=2026-03-30T07:00:00.000Z`, { label: "drop one occurrence" })
    await list(ada, "2026-03-26T00:00:00.000Z", "2026-04-05T00:00:00.000Z", "after both")
    await ada.put(path, { body: { editScope: "this_and_future", occurrenceDate: "2026-03-31T07:00:00.000Z", newEventId: world.id("rest"), updates: { encryptedContent: sealed("rest"), encryptionKeyVersion: 2 } }, label: "split the series" })
    await list(ada, "2026-03-26T00:00:00.000Z", "2026-04-05T00:00:00.000Z", "after the split")
    await ada.put(`/api/recurring/event/${autumn.id}`, { body: { editScope: "all", updates: { start: "2026-10-18T02:30:00.000Z", end: "2026-10-18T03:30:00.000Z" } }, label: "move every occurrence" })
    await list(ada, "2026-10-17T00:00:00.000Z", "2026-11-10T00:00:00.000Z", "after moving all")
    await ada.put(path, { body: { editScope: "this_only", occurrenceDate: "2026-03-28T03:00:00.000Z", newEventId: world.id("never"), updates: {} }, label: "an occurrence that does not exist" })
    await ada.delete(`/api/recurring/event/${monthly.id}?deleteScope=all`, { label: "delete a series" })
    await ada.get("/api/events/search-corpus?limit=50&includeExceptions=true", { label: "the corpus with exceptions" })
    await ada.get("/api/events/trash")
  },
}

export const reminders: Scenario = {
  name: "reminders",
  async run(world) {
    const { user: ada, calendarId } = await planner(world)
    const { user: bob } = await planner(world, "bob")
    const start = world.at(3 * 24 * 60)
    const later = event(world, calendarId, "later", { start, end: world.at(3 * 24 * 60 + 60), reminder: 15 })
    await ada.post("/api/events", { body: later, label: "create with a reminder" })
    const path = `/api/notifications/event/${later.id}`
    await ada.get(path, { label: "its reminders" })
    await ada.put(path, { body: { notifications: [{ notificationType: "browser", minutesBefore: 10, isEnabled: true, encryptedLead: note("lead") }, { notificationType: "email", minutesBefore: 60, isEnabled: false }], encryptedDisplayTitle: note("title") }, label: "set reminders" })
    await ada.put(path, { body: { notifications: [{ notificationType: "pigeon", minutesBefore: 10, isEnabled: true }] }, label: "an unknown kind" })
    await ada.put(`${path}/sealed`, { body: { encryptedDisplayTitle: note("title 2"), leads: [{ minutesBefore: 10, encryptedLead: note("lead 2") }] }, label: "reseal" })
    await bob.get(path, { label: "someone else's reminders" })
    await bob.put(path, { body: { notifications: [] }, label: "change someone else's reminders" })
    await ada.get(path, { label: "after changing" })
    await ada.put(`/api/events/${later.id}`, { body: { start: world.at(4 * 24 * 60), end: world.at(4 * 24 * 60 + 60) }, label: "moving the event moves them" })
    await ada.get(path, { label: "after moving" })
    await ada.delete(path, { label: "remove reminders" })
    await ada.get(path, { label: "after removing" })
  },
}

/** The same numbers on both sides: a linear congruential generator with a fixed seed. */
function numbers(seed: number) {
  let state = seed
  const below = (limit: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff
    return Math.floor((state / 0x8000_0000) * limit)
  }
  const pick = <T>(from: readonly T[]): T => from[below(from.length)] as T
  const some = (from: readonly number[]) => from.filter(() => below(3) === 0)
  return { below, pick, some }
}

const DAY = 86_400_000
const ZONES = ["Europe/Amsterdam", "America/New_York", "Australia/Lord_Howe", "America/Sao_Paulo", "Asia/Kolkata", "Pacific/Apia", "UTC", "+05:30"]
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index)
const filled = (name: string, values: number[]) => (values.length > 0 ? { [name]: values } : {})

/** Many generated rules in many zones, listed over random ranges, then with occurrences dropped and series split. */
export const expansion: Scenario = {
  name: "expansion",
  async run(world) {
    const { user: ada, calendarId } = await planner(world)
    const { below, pick, some } = numbers(20_260_329)
    const moment = (fromDay: number, days: number) => new Date(Date.UTC(2024, 0, 1) + (fromDay + below(days)) * DAY + below(48) * 1_800_000)
    const series: string[] = []
    for (let index = 0; index < 90; index++) {
      const frequency = pick(["daily", "weekly", "monthly", "yearly"] as const)
      const start = moment(0, 1000)
      const ending = below(3)
      const until = new Date(start.getTime() + below(900) * DAY).toISOString()
      const recurrence = rule({
        frequency,
        interval: 1 + below(4),
        ...(ending === 1 ? { count: 1 + below(40) } : ending === 2 ? { until: pick([until, until.slice(0, 10), `${until.slice(0, 19)}+02:00`]) } : {}),
        ...(below(2) ? { timezone: pick(ZONES) } : {}),
        ...(frequency === "daily" || frequency === "weekly" ? filled("byWeekDay", some(range(0, 6))) : filled("byMonthDay", some([1, 15, 28, 29, 30, 31]))),
        ...(frequency === "yearly" ? filled("byMonth", some(range(1, 12))) : {}),
      })
      const body = event(world, calendarId, `series ${index}`, { recurrence, timezone: pick(ZONES), allDay: below(6) === 0, start: start.toISOString(), end: new Date(start.getTime() + below(60) * 1_800_000).toISOString() })
      await ada.post("/api/events", { body, label: `create ${index} ${recurrence}` })
      series.push(body.id)
    }
    const listings = async (name: string) => {
      for (let index = 0; index < 20; index++) {
        const from = moment(-60, 1500)
        await list(ada, from.toISOString(), new Date(from.getTime() + (1 + below(pick([3, 40, 200]))) * DAY).toISOString(), `${name} ${index}`)
      }
    }
    await listings("range")
    const seen = await ada.get("/api/events?start=2026-02-01T00:00:00.000Z&end=2026-04-30T00:00:00.000Z", { label: "a spring" })
    const occurrences = (seen.body.events as { id: string; start: string }[]).filter((one) => one.id.includes("_"))
    for (let index = 0; index < 30 && occurrences.length > 0; index++) {
      const one = pick(occurrences)
      const scope = pick(["this_only", "this_and_future"])
      const path = `/api/recurring/event/${one.id.slice(0, 32)}`
      if (below(2)) await ada.delete(`${path}?deleteScope=${scope}&occurrenceDate=${one.start}`, { label: `drop ${scope} ${index}` })
      else await ada.put(path, { body: { editScope: scope, occurrenceDate: one.start, newEventId: world.id(`edit ${index}`), updates: { encryptedContent: sealed(`edit ${index}`), encryptionKeyVersion: 2, ...(below(2) ? { start: new Date(Date.parse(one.start) + 3_600_000).toISOString() } : {}) } }, label: `edit ${scope} ${index}` })
    }
    await listings("range after edits")
  },
}

/** Who takes part in an event and its series, how they merge and in which order they show. */
export const participants: Scenario = {
  name: "participants",
  async run(world) {
    const { user: ada, calendarId } = await planner(world)
    const { user: bob } = await planner(world, "bob")
    const guest = (name: string, extra: Record<string, unknown> = {}) => ({ email: `${name}@example.com`, displayName: name, ...extra })
    const named = ["Zoë", "zoe", "Émile", "emil", "_x", "10", "9", "Ångström", "ø", "straße", "Łódź", "bob", "B ob"].map((displayName, index) => ({ email: `guest${index}@example.com`, displayName }))
    const weekly = event(world, calendarId, "weekly", { recurrence: rule({ frequency: "weekly" }), participants: [...named, guest("ann", { status: "accepted" }), { email: "MAILTO:Ann@example.com" }, { email: bob.email, role: "attendee" }] })
    const path = `/api/events/${weekly.id}`
    await ada.post("/api/events", { body: weekly, label: "create a series with guests" })
    await ada.get(path, { label: "the series" })
    await list(ada, "2026-06-01T00:00:00.000Z", "2026-06-20T00:00:00.000Z", "its occurrences")
    await bob.get(path, { label: "a guest reads it" })
    await ada.put(path, { body: { participants: [guest("ann", { status: "tentative" }), guest("carol", { role: "organizer" })] }, label: "replace the guests" })
    await ada.get(path, { label: "after replacing" })
    const scoped = `/api/recurring/event/${weekly.id}`
    const child = (name: string) => ({ encryptedContent: sealed(name), encryptionKeyVersion: 2 })
    await ada.put(scoped, { body: { editScope: "this_only", occurrenceDate: "2026-06-08T09:00:00.000Z", newEventId: world.id("one"), updates: child("one") }, label: "one occurrence inherits them" })
    await ada.put(scoped, { body: { editScope: "this_only", occurrenceDate: "2026-06-08T09:00:00.000Z", newEventId: world.id("twice"), updates: child("twice") }, label: "the same occurrence twice" })
    await ada.put(scoped, { body: { editScope: "this_and_future", occurrenceDate: "2026-06-22T09:00:00.000Z", newEventId: world.id("rest"), updates: { ...child("rest"), participants: [guest("dora")] } }, label: "a new half with its own" })
    await ada.put(scoped, { body: { editScope: "all", updates: { participants: [] } }, label: "nobody but the owner" })
    await ada.put(scoped, { body: { editScope: "all", updates: { color: "teal", reminder: 12.7, categoryId: "" } }, label: "guests left alone" })
    await list(ada, "2026-06-01T00:00:00.000Z", "2026-07-20T00:00:00.000Z", "all of it")
    for (const updates of [{ calendarId: "unknown" }, { categoryId: "unknown" }, { recurrence: "nonsense" }, { start: "nonsense" }, { encryptedContent: sealed("old"), encryptionKeyVersion: 1 }, { reminder: 1e12 }]) await ada.put(scoped, { body: { editScope: "all", updates }, label: `refused ${JSON.stringify(updates)}` })
    for (const query of ["deleteScope=this_only", "deleteScope=this_and_future", "deleteScope=this_only&occurrenceDate=nonsense", "deleteScope=never"]) await ada.delete(`${scoped}?${query}`, { label: `refused ${query}` })
    await bob.put(scoped, { body: { editScope: "all", updates: { color: "rose" } }, label: "someone else's series" })
    await bob.post("/api/events/bulk", { body: { action: "delete", eventIds: [weekly.id] }, label: "delete someone else's in bulk" })
    await ada.post("/api/events/bulk", { body: { action: "duplicate", eventIds: [weekly.id] }, label: "duplicate in bulk" })
    await ada.delete(`${scoped}?deleteScope=all`, { label: "delete the series" })
    const trash = await ada.get("/api/events/trash")
    const entry = String((trash.body.events ?? [])[0]?.id)
    await ada.post(`/api/events/trash/${entry}/restore`, { label: "restore the series" })
    await ada.get(path, { label: "the restored series" })
    await list(ada, "2026-06-01T00:00:00.000Z", "2026-07-20T00:00:00.000Z", "all of it again")
  },
}
