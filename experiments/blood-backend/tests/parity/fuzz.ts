// Random but mostly legal use of the API: whole sequences by two accounts, in which ids a server made are used again.
import type { Client, Json, World } from "./harness"
import { type Operation, type Schema, bodyOf, operations, resolved } from "./probes"
import { randomizer } from "./random"
import { REACHES_OUT } from "./scenarios"
import { sealed } from "./scenarios/calendars"

/** What one side calls a thing and what the other side calls it; the same text when a client chose the id. */
export type Named = readonly [rust: string, blood: string]
/** Ends the account, leaves this machine, never ends, or takes minutes of key derivation. */
const LEFT_OUT = new Set([...REACHES_OUT, "deleteAccount", "bootstrapMailAccount", "rotateMailKey", "streamMailEvents", "completeAccountRecovery", "startAccountRecovery", "putRecoveryKit", "createInvite", "syncSubscription", "createSubscription", "sendTestPush"])
/** The operations whose rows others build on, and those that build on them, come up more often. */
const OFTEN: Record<string, number> = { createEvent: 16, listEvents: 12, editRecurringEvent: 10, updateEvent: 8, getEvent: 6, bulkEvents: 6, restoreTrashedEvent: 6, listTrashedEvents: 6, deleteRecurringEvent: 6, setEventNotifications: 6, importSubscriptionIcs: 6, syncListItems: 6, updateListItem: 6, sealEventEncryption: 5, createCategory: 4, createCalendar: 4, createListItem: 4, updateSettings: 4, deleteEvent: 4, updateCalendar: 3 }
const weighted = operations.filter((o) => !LEFT_OUT.has(o.id)).flatMap((o) => Array<Operation>(OFTEN[o.id] ?? 1).fill(o))

/** The pool a nested object's id belongs to; the trash keeps ids of its own. */
const PLURAL: Record<string, string> = { calendar: "calendars", calendars: "calendars", category: "categories", categories: "categories", event: "events", occurrence: "events", participants: "participants", user: "users", owner: "users", notifications: "reminders", share: "shares" }

/** What a sequence begins with, so that there is something to change. */
const starting = operations.filter((o) => /^(createEvent|createCategory|createCalendar|createListItem|importSubscriptionIcs|listEvents)$/.test(o.id)).flatMap((o) => Array<Operation>(o.id === "createEvent" ? 5 : 1).fill(o))

const listing = operations.find((o) => o.id === "listEvents") as Operation

const COLORS = ["blue", "rose", "teal", "#336699", "#ff00ff", "red"]
const ZONES = ["Europe/Amsterdam", "America/New_York", "Australia/Lord_Howe", "Asia/Kolkata", "Pacific/Apia", "UTC", "+05:30"]
const EMAILS = ["guest@example.com", "Ann@Example.com", "MAILTO:ann@example.com", "bee@example.com"]
const note = (text: string) => `v1.${"A".repeat(16)}.${Buffer.from(text.padEnd(24)).toString("base64url")}`
const PLACEHOLDER = /~(\d+)~/g

export interface Step { readonly operation: Operation; readonly by: number; readonly path: string; readonly raw: string | undefined }

/** Makes the requests of one seed; `learn` adds the ids both answers of a request held in the same place. */
export function fuzzer(seed: number, worlds: readonly [World, World]) {
  const pools: Record<string, number[]> = {}
  const names: Named[] = []
  const add = (kind: string, name: Named) => {
    const known = names.findIndex(([rust]) => rust === name[0])
    const index = known >= 0 ? known : names.push(name) - 1
    const pool = (pools[kind] ??= [])
    if (!pool.includes(index)) pool.push(index)
    return `~${index}~`
  }
  const { random, pick, mutate, parameter } = randomizer(seed, () => ["unknown", "0".repeat(32)])
  const chance = (share: number) => random() < share
  const known = (kind: string) => {
    const pool = pools[kind] ?? []
    return pool.length === 0 || chance(0.04) ? "unknown" : `~${pool[Math.floor(random() ** 0.5 * pool.length)]}~`
  }
  let made = 0
  let steps = 0
  /** Occurrences a listing showed, which the edits of a series aim at. */
  const occurrences: { event: number; start: string }[] = []
  let aim: { event: number; start: string } | undefined
  /** Both sides must know that the client chose this id. */
  const chosen = (name: string) => worlds.map((world) => world.id(name))[0] ?? name
  const fresh = (kind: string) => (chance(0.04) ? known(kind) : chosen(`${seed}-${made++}`))
  const minute = 60_000
  /** Weeks around both clock changes of 2026. */
  const moment = () => Date.UTC(2026, pick([2, 2, 9, 5]), 20 + Math.floor(random() * 14), Math.floor(random() * 24), pick([0, 30, 15]))

  function rule(): Record<string, Json> {
    const frequency = pick(["daily", "weekly", "monthly", "yearly"])
    const some = (values: number[]) => values.filter(() => chance(0.35))
    return {
      frequency,
      interval: 1 + Math.floor(random() * 3),
      ...(chance(0.4) ? { count: 1 + Math.floor(random() * 12) } : chance(0.4) ? { until: new Date(moment() + 20 * 86_400_000).toISOString() } : {}),
      ...(chance(0.5) ? { timezone: pick(ZONES) } : {}),
      ...(frequency === "weekly" || frequency === "daily" ? { byWeekDay: some([0, 1, 2, 3, 4, 5, 6]) } : { byMonthDay: some([1, 15, 28, 29, 30, 31]) }),
      ...(frequency === "yearly" ? { byMonth: some([3, 4, 6, 10]) } : {}),
    }
  }

  /** A legal value for a member of this name, where its schema alone does not say what is legal. */
  function byName(name: string, operation: string): Json | undefined {
    if (/^(id|newEventId)$/.test(name)) return fresh(/ListItem/.test(operation) ? "lists" : /ListShare/.test(operation) ? "shares" : "events")
    if (/^(targetCalendarId|calendarId|defaultCalendarId)$/.test(name)) return known("calendars")
    if (name === "categoryId") return chance(0.1) ? "" : known("categories")
    if (name === "eventIds") return Array.from({ length: 1 + Math.floor(random() * 2) }, () => known("events"))
    if (name === "eventId" || name === "externalId" || name === "seriesExternalId") return known("events")
    if (name === "shareId") return known("shares")
    if (/^encryptedLead$|DisplayTitle$/.test(name)) return note(pick(["a", "b"]))
    if (/^encrypted(Key|Settings)$|^sealedKey$|encrypted(Content|Name|Url|Preferences|Trust|Record)$/i.test(name)) return sealed(pick(["one", "two", "three"]))
    if (name === "encryptionKeyVersion") return chance(0.05) ? 1 : 2
    if (name === "attributesEncrypted") return chance(0.8)
    if (name === "workingDays") return pick(["[1,2,3,4,5]", "[0,6]", "[]"])
    if (name === "workingHoursStart") return pick([6, 8, 9])
    if (name === "workingHoursEnd") return pick([17, 18, 23])
    if (name === "defaultEventDuration") return pick([15, 30, 60])
    if (name === "afterKind") return pick(["calendarName", "categoryName", "trashEvent"])
    if (name === "afterId") return ""
    if (name === "token") return "a".repeat(64)
    if (name === "color") return pick(COLORS)
    if (name === "colorScheme") return "dark"
    if (/timezone/i.test(name)) return pick(ZONES)
    if (name === "recurrence") return JSON.stringify(rule())
    if (name === "rule") return chance(0.5) ? rule() : pick(["FREQ=DAILY", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE", "FREQ=MONTHLY;BYDAY=2TU;COUNT=5", JSON.stringify(rule())])
    if (/email$/i.test(name)) return pick(EMAILS)
    if (name === "emails") return EMAILS
    if (name === "occurrenceDate") return aim && !chance(0.1) ? aim.start : new Date(moment()).toISOString()
    if (name === "updatedAfter" || /Date$/.test(name)) return new Date(moment()).toISOString()
    if (name === "excludedDates") return [new Date(moment()).toISOString()]
    if (name === "expectedUpdatedAt" || name === "updatedAt") return (pools.stamps?.length ?? 0) > 0 ? known("stamps") : new Date(moment()).toISOString()
    if (/^(edit|delete)Scope$/.test(name)) return pick(["this_only", "this_and_future", "all"])
    if (name === "action") return pick(operation === "deleteCalendar" ? ["delete_events", "move_events"] : ["move", "delete", "duplicate"])
    if (name === "notificationType") return chance(0.05) ? "push" : pick(["browser", "email"])
    if (name === "status") return pick(["accepted", "declined", "tentative", "pending"])
    if (name === "role") return chance(0.03) ? "optional" : pick(["attendee", "attendee", "organizer"])
    if (name === "reminder" || name === "minutesBefore") return pick([0, 5, 15, 60, 1440])
    if (name === "blindIndexTokens") return ["token"]
    if (name === "timeFormat") return pick(["12h", "24h"])
    if (name === "theme") return pick(["dark", "light", "system"])
    if (name === "defaultView") return pick(["month", "week", "day"])
    if (name === "platform") return "ios"
    if (name === "bundleId") return pick(["onl.solace.calendar", "onl.solace.mail"])
    if (name === "environment") return pick(["production", "sandbox"])
    if (name === "limit") return String(pick([1, 10, 50]))
    if (name === "offset") return String(pick([0, 1, 5]))
    return undefined
  }

  /** Members that are only legal together, or that mostly refuse a request. */
  function agree(filled: Record<string, Json>) {
    for (const [member, pool] of [["categoryId", "categories"], ["shareId", "shares"]] as const) if (filled[member] === "unknown" && !pools[pool]?.length) delete filled[member]
    if ("invitationContent" in filled && !(chance(0.3) && "participants" in filled && "encryptedContent" in filled)) delete filled.invitationContent
    if ("encryptedContent" in filled && !("encryptionKeyVersion" in filled) && chance(0.9)) filled.encryptionKeyVersion = 2
    if ("expectedEncryptedPreferences" in filled && chance(0.7)) delete filled.expectedEncryptedPreferences
    if (("seriesExternalId" in filled) !== ("occurrenceDate" in filled) && "externalId" in filled) {
      delete filled.seriesExternalId
      delete filled.occurrenceDate
    }
    if (typeof filled.start === "string" || typeof filled.end === "string") {
      const start = moment()
      if ("start" in filled) filled.start = new Date(start).toISOString()
      if ("end" in filled) filled.end = new Date(start + (chance(0.05) ? -30 : pick([30, 60, 1440, 2880])) * minute).toISOString()
    }
    return filled
  }

  function fill(schema: Schema, name: string, operation: string, depth = 0): Json {
    const named = byName(name, operation)
    if (named !== undefined) return named
    const s = resolved(schema)
    if (s.enum) return pick(s.enum as string[])
    const choices = (s.oneOf ?? s.anyOf) as Schema[] | undefined
    if (choices) return fill(pick(choices), name, operation, depth)
    const type = Array.isArray(s.type) ? s.type[0] : s.type
    if (type === "object" || s.properties) {
      const members = Object.entries((s.properties ?? {}) as Record<string, Schema>).filter(([member]) => (s.required ?? []).includes(member) || chance(0.45))
      return agree(Object.fromEntries(members.map(([member, inner]) => [member, fill(inner, member, operation, depth + 1)])))
    }
    if (type === "array") return depth > 3 ? [] : Array.from({ length: chance(0.05) ? 0 : 1 + Math.floor(random() * 3) }, () => fill(s.items as Schema, name, operation, depth + 1))
    if (type === "integer" || type === "number") return Number(s.minimum ?? 0) + Math.floor(random() * 5)
    if (type === "boolean") return chance(0.5)
    return "sample"
  }

  function next(): Step {
    const wanted = pick(steps++ < 15 ? starting : weighted)
    const operation = /RecurringEvent$/.test(wanted.id) && occurrences.length === 0 ? listing : wanted
    const kind = operation.path.split("/")[2] ?? ""
    const place = kind === "recurring" || kind === "notifications" ? "events" : operation.path.includes("/trash/") ? "trash" : operation.path.includes("/invites/") ? "invites" : kind
    aim = operation.path.startsWith("/api/recurring/event") && occurrences.length > 0 && chance(0.85) ? pick(occurrences.slice(-40)) : undefined
    const path = operation.path.replace(/\{[^}]+\}/g, () => (chance(0.05) ? parameter() : aim ? `~${aim.event}~` : known(place)))
    const from = moment()
    const query = ((operation.definition.parameters ?? []) as { in: string; name: string; required?: boolean }[])
      .filter((p) => p.in === "query" && (p.required || chance(0.6)))
      .map((p) => {
        const value = chance(0.05) ? decodeURIComponent(parameter()) : p.name === "start" ? new Date(from - 9 * 86_400_000).toISOString() : p.name === "end" ? new Date(from + pick([1, 14, 60]) * 86_400_000).toISOString() : byName(p.name, operation.id)
        return `${p.name}=${encodeURIComponent(typeof value === "string" ? value : pick(["true", "false"])).replace(/%7E/gi, "~")}`
      })
    const schema = bodyOf(operation)
    const body = schema ? fill(schema, "", operation.id) : undefined
    return { operation, by: chance(0.08) ? 1 : 0, path: `${path}${query.length ? `?${query.join("&")}` : ""}`, raw: body === undefined ? undefined : JSON.stringify(chance(0.1) ? mutate(body, 0.04) : body) }
  }

  /** The request as one side sees it. */
  const spoken = (text: string, side: 0 | 1) => text.replace(PLACEHOLDER, (_, index: string) => names[Number(index)]?.[side] ?? "unknown")

  function learn(rust: Json, blood: Json, kind: string) {
    if (Array.isArray(rust) && Array.isArray(blood)) return rust.forEach((item, i) => learn(item, blood[i] ?? null, kind))
    if (!rust || !blood || typeof rust !== "object" || typeof blood !== "object" || Array.isArray(rust) || Array.isArray(blood)) return
    for (const [member, item] of Object.entries(rust)) {
      const other = blood[member]
      if (typeof item === "string" && typeof other === "string") {
        if (member === "updatedAt" && kind === "lists") add("stamps", [item, other])
        const occurrence = member === "id" && kind === "events" ? /^([0-9a-z]{25,32})_/.exec(item) : null
        if (occurrence && typeof rust.start === "string") {
          const event = names.findIndex(([known]) => known === occurrence[1])
          if (event >= 0) occurrences.push({ event, start: rust.start })
          continue
        }
        const place = member === "id" ? kind : ({ calendarId: "calendars", categoryId: "categories", eventId: "events" } as Record<string, string>)[member]
        if (place && item !== "") add(place, [item, other])
      } else learn(item, other ?? null, PLURAL[member] ?? kind)
    }
  }

  async function run(client: Client, step: Step, side: 0 | 1) {
    const label = `${step.operation.id} ${spoken(step.path, 0)} ${spoken(step.raw ?? "", 0)}`.slice(0, 700)
    return client.call(step.operation.method, spoken(step.path, side), { raw: step.raw === undefined ? undefined : spoken(step.raw, side), headers: { "content-type": "application/json" }, label })
  }
  /** A deleted row is mostly left alone from then on. */
  function forget(step: Step) {
    const index = Number(/~(\d+)~/.exec(step.path)?.[1] ?? -1)
    if (chance(0.8)) for (const kind of Object.keys(pools)) pools[kind] = (pools[kind] ?? []).filter((known) => known !== index)
  }
  return { next, run, learn, forget }
}
