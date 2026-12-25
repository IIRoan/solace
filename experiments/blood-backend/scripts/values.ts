// Sends many readings of one kind of value (dates, zones, rules, iCalendar, JSON) to both backends and compares what each understood.
// usage: values.ts [--backend blood|blood-release] [--seed 1] [--count 2000] [--only dates,rules] [--json file] [--verbose]; exits 1 on a difference.
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { type Json, type World, differences } from "../tests/parity/harness"
import { DATES, randomizer } from "../tests/parity/random"
import { event, planner } from "../tests/parity/scenarios/calendars"
import { type Lane, inLanes, worldsOf } from "./lanes"
import { REPO } from "./lib"

const { values } = parseArgs({
  options: { backend: { type: "string", default: "blood-release" }, seed: { type: "string", default: "1" }, count: { type: "string", default: "2000" }, only: { type: "string" }, json: { type: "string" }, verbose: { type: "boolean", default: false } },
})
const count = Number(values.count)
const { random, pick } = randomizer(Number(values.seed), () => ["x"])
const some = <T>(chance: number, make: () => T): T | undefined => (random() < chance ? make() : undefined)
const upTo = (n: number) => Math.floor(random() * (n + 1))
const two = (n: number) => String(n).padStart(2, "0")
/** White space of Unicode or JavaScript, and three characters that look like it. */
const SPACES = ["\u0085", "\u00a0", "\u2003", "\u3000", "\ufeff", "\u000b", "\u180e", "\u200b", "\u001f"]
/** One character dropped, doubled or replaced, or spaces at both ends. */
function slip(text: string) {
  const at = upTo(text.length - 1)
  if (random() < 0.25) return `${pick(SPACES)}${text}${pick(SPACES)}`
  return pick([text.slice(0, at) + text.slice(at + 1), text.slice(0, at) + text.charAt(at) + text.slice(at), text.slice(0, at) + pick([..."0129-+:.,TtZz []é\u0000;=\"\\\n"]) + text.slice(at + 1)])
}

type Planner = Awaited<ReturnType<typeof planner>>
interface Side { readonly world: World; readonly user: Planner["user"]; readonly calendarId: string }
interface Kind {
  readonly what: string
  readonly inputs: () => readonly string[]
  /** What this side made of the input; ids and times stay as answered. */
  readonly ask: (side: Side, input: string, index: number) => Promise<Json>
  /** Inputs that may differ, for the reason given. */
  readonly explained?: { readonly inputs: RegExp; readonly reason: string }
}

const ZONES = [...new Set([...Intl.supportedValuesOf("timeZone"), ...readFileSync("/usr/share/zoneinfo/tzdata.zi", "utf8").split("\n").flatMap((line) => (line.startsWith("L ") ? [line.split(" ")[2] ?? ""] : line.startsWith("Z ") ? [line.split(" ")[1] ?? ""] : []))])]
const zone = () => (random() < 0.5 ? pick(["Europe/Amsterdam", "America/New_York", "Australia/Lord_Howe", "UTC", "Africa/Casablanca", "Asia/Kathmandu"]) : pick(ZONES))
const day = () => `${pick(["2024", "2025", "2026", "2027", "2028"])}-${two(1 + upTo(11))}-${two(1 + upTo(28))}`

function date() {
  const year = pick(["2026", "2024", "1900", "0000", "0001", "9999", "1969", "+002026", "-000001", "+009999", "-009999", "26", "+010000"])
  const [month, dayOfMonth] = [two(upTo(13)), two(upTo(32))]
  const at = pick(["T", "t", " ", "", "_"])
  const clock = pick([() => "", () => two(upTo(24)), () => `${two(upTo(24))}:${two(upTo(60))}`, () => `${two(upTo(24))}:${two(upTo(60))}:${two(upTo(61))}`, () => `${two(upTo(24))}${two(upTo(59))}${two(upTo(59))}`])()
  const fraction = some(0.4, () => `${pick([".", ","])}${"1234567890123".slice(0, upTo(12))}`) ?? ""
  const offset = pick(["Z", "z", "", "+01:00", "-01:30", "+0100", "+01", "+25:59", "+26:00", "-00:00", "+01:00:30", " +01:00", "[Europe/Amsterdam]", "+01:00[Europe/Amsterdam]", "Z[UTC]", "[u-ca=iso8601]", "GMT"])
  const made = random() < 0.12 ? `${pick(["Mon, ", "Tue, ", "", "mon, "])}${pick(["5", "05", "31"])} ${pick(["Jan", "Feb", "jan", "January"])} ${pick(["2026", "26", "99"])} ${two(upTo(24))}:${two(upTo(59))}${pick([":30", "", ":60"])}${pick([" GMT", " +0100", " EST", "", " Z"])}` : random() < 0.1 ? `${year}${month}${dayOfMonth}${at}${clock}${offset}` : `${year}-${month}-${dayOfMonth}${clock === "" && random() < 0.7 ? "" : at + clock + fraction + offset}`
  return random() < 0.15 ? slip(made) : made
}

const list = (n: number, make: () => number) => Array.from({ length: 1 + upTo(n) }, make)
function rule() {
  const frequency = pick(["daily", "weekly", "monthly", "yearly"])
  // Both together are refused, so that is left to the slips below.
  const ends = random()
  const made = {
    frequency, interval: pick([1, 1, 1, 2, 3, 5, 13]),
    count: ends < 0.35 ? pick([1, 2, 3, 10, 52, 400]) : undefined, until: ends < 0.65 ? undefined : (() => `${day()}${pick(["", "T09:00:00.000Z", "T08:59:59.999Z", "T23:59:59+02:00"])}`)(),
    timezone: some(0.3, zone),
    byWeekDay: some(frequency === "weekly" ? 0.6 : 0.2, () => list(4, () => upTo(6))), byMonthDay: some(frequency === "monthly" ? 0.6 : 0.2, () => list(3, () => pick([1, 15, 28, 29, 30, 31, -1, -2, -31]))), byMonth: some(frequency === "yearly" ? 0.6 : 0.2, () => list(3, () => 1 + upTo(11))),
  }
  const text = JSON.stringify(random() < 0.06 ? { ...made, [pick(["interval", "count", "byMonth", "byWeekDay", "frequency", "until"])]: pick([0, -1, 1.5, "2", null, [], [13], [7], "hourly", 1e6]) } : made)
  return JSON.stringify({ rule: text, zone: zone(), day: day(), time: pick(["00:00", "02:30", "09:00", "23:30"]), minutes: pick([0, 30, 60, 1440, 4000]) })
}

const FIXTURES = join(REPO, "apps/backend/tests/fixtures/ics")
const files = readdirSync(FIXTURES).filter((name) => name.endsWith(".ics")).map((name) => readFileSync(join(FIXTURES, name), "utf8").slice(0, 60_000))
const stamp = () => pick([() => `:${day().replaceAll("-", "")}T${two(upTo(23))}0000Z`, () => `:${day().replaceAll("-", "")}T${two(upTo(23))}3000`, () => `;VALUE=DATE:${day().replaceAll("-", "")}`, () => `;TZID=${zone()}:${day().replaceAll("-", "")}T${two(upTo(23))}0000`, () => `;TZID="${pick(["W. Europe Standard Time", "(UTC+01:00) Amsterdam, Berlin", "Custom", "/mozilla.org/20050126_1/Europe/Paris", "GMT+0200", "EST"])}":${day().replaceAll("-", "")}T090000`])()
const words = () => pick(["Lunch", "Caf\u00e9 \u2013 \u{1F355}", "a\\, b\\; c\\nd\\\\", "", "x".repeat(90), "<b>hi</b>", "\\N", "semi;colon:colon"])
function calendarFile() {
  if (random() < 0.3) {
    const lines = pick(files).split(/\r?\n/)
    for (let i = 0; i < 1 + upTo(3); i++) {
      const at = upTo(lines.length - 1)
      const line = lines[at] ?? ""
      lines.splice(at, 1, ...pick([[], [line, line], [slip(line)], [slip(line)], [lines[upTo(lines.length - 1)] ?? ""]]))
    }
    return lines.join(pick(["\r\n", "\n"]))
  }
  const uid = `${upTo(1e9)}@example.com`
  const entry = (extra: (string | undefined)[]) => ["BEGIN:VEVENT", some(0.97, () => `UID:${uid}`), `DTSTART${stamp()}`, some(0.6, () => `DTEND${stamp()}`), some(0.2, () => `DURATION:${pick(["PT1H", "P1D", "P1W", "-PT1H", "PT", "P1DT2H30M", "+PT15M"])}`), `SUMMARY${pick(["", ";LANGUAGE=nl", ';X="a:b;c"'])}:${words()}`, some(0.5, () => `LOCATION:${words()}`), some(0.5, () => `DESCRIPTION:${words()}`), some(0.3, () => `STATUS:${pick(["CONFIRMED", "CANCELLED", "tentative", "?"])}`), some(0.3, () => `SEQUENCE:${pick(["0", "3", "-1", "x", "1.5"])}`), some(0.4, () => `ORGANIZER;CN=${pick(["Olga", '"O, lga"', ""])}:${pick(["mailto:olga@example.com", "MAILTO:OLGA@EXAMPLE.COM", "olga", "urn:uuid:1"])}`), some(0.4, () => `ATTENDEE;CN=Ada;PARTSTAT=${pick(["ACCEPTED", "NEEDS-ACTION", "declined", "x"])};ROLE=${pick(["REQ-PARTICIPANT", "OPT-PARTICIPANT", "CHAIR"])}:mailto:ada@example.com`), some(0.1, () => `ATTENDEE:${pick(["mailto:", "mailto:bob@example.com", "https://example.com/bob"])}`), ...extra, "END:VEVENT"]
  const repeats = some(0.5, () => [`RRULE:FREQ=${pick(["DAILY", "WEEKLY", "MONTHLY", "YEARLY", "HOURLY", "weekly"])}${pick(["", ";INTERVAL=2", ";INTERVAL=0"])}${pick(["", ";COUNT=5", ";COUNT=0", ";UNTIL=20270101", ";UNTIL=20270101T000000Z", ";UNTIL=x"])}${pick(["", ";BYDAY=MO,WE", ";BYDAY=1MO,-1FR", ";BYMONTHDAY=31,-1", ";BYMONTH=2,12", ";BYSETPOS=-1;BYDAY=MO,TU", ";WKST=SU"])}`, some(0.3, () => `EXDATE${stamp()}${pick(["", ",20260101T000000Z"])}`), some(0.2, () => `RDATE${stamp()}`)]) ?? []
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", `METHOD:${pick(["REQUEST", "REQUEST", "PUBLISH", "CANCEL", "REPLY", "x"])}`, some(0.3, () => `X-WR-TIMEZONE:${zone()}`), ...(some(0.25, () => ["BEGIN:VTIMEZONE", "TZID:Custom", "BEGIN:STANDARD", "DTSTART:19701025T030000", `TZOFFSETFROM:${pick(["+0200", "-0330", "+02"])}`, `TZOFFSETTO:${pick(["+0100", "-0430", "+0545", "x"])}`, "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU", "END:STANDARD", "BEGIN:DAYLIGHT", "DTSTART:19700329T020000", "TZOFFSETFROM:+0100", "TZOFFSETTO:+0200", "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU", "END:DAYLIGHT", "END:VTIMEZONE"]) ?? []), ...entry(repeats), ...(some(0.3, () => entry([`RECURRENCE-ID${stamp()}`])) ?? []), some(0.98, () => "END:VCALENDAR")].filter((line) => line !== undefined)
  const folded = lines.map((line) => (line.length > 70 && random() < 0.8 ? line.replace(/(.{60})/gu, "$1\r\n ") : line))
  return `${(random() < 0.15 ? folded.map((line) => (random() < 0.05 ? slip(line) : line)) : folded).join(pick(["\r\n", "\r\n", "\n"]))}\r\n`
}

const TOKENS = ["0", "-0", "1.0", "1e1", "1E+1", "15.0", "1.5", "1e400", "-1e400", "1e-400", "01", "1.", ".5", "+1", "-", "0x10", "Infinity", "NaN", "2147483647", "2147483648", "9223372036854775807", "9223372036854775808", "18446744073709551616", "123456789012345678901234567890", "1e2147483648", "0.1e1", "true", "TRUE", "nul", "null", "undefined", "'a'", '"15"', '"\\u0000"', '"\\ud800"', '"\\udc00\\ud800"', '"\\ud83d\\ude00"', '"\\uD83D"', '"\\x41"', '"\\u12"', '"\\u12G4"', '"\\/"', '"\\a"', '"\t"', '"\n"', '"\u007f"', '"\u2028"', "[]", "[15]", "[,]", "[1,]", "{}", '{"a":1,}', '{"a":1,"a":2}', "{a:1}", '{"a" 1}', "/*c*/1", "1//", "15 ", "\u00a015", "\ufeff15", "", '"', '"\\"', "[[[[", "]"]
function json() {
  const name = pick(["reminder", "encryptionKeyVersion", "start", "encryptedContent", "isAllDay", "recurrence", "participants", "extra", "__proto__", ""])
  const token = pick(TOKENS)
  const members = [`"${name}":${token}`, '"start":"2026-06-01T09:00:00.000Z"', '"end":"2026-06-01T10:00:00.000Z"', '"calendarId":"<calendar>"', '"encryptedContent":"<sealed>"', '"encryptionKeyVersion":2', '"id":"<id>"']
  const body = `{${(random() < 0.5 ? members : members.toReversed()).join(pick([",", ", ", ",\n\t"]))}}`
  return pick([() => body, () => body, () => body, () => token, () => ` \r\n${body}\n`, () => `\ufeff${body}`, () => `${body}x`, () => body.slice(0, upTo(body.length)), () => slip(body), () => `[${body}]`])()
}

const plain = (side: Side, body: Json): Json => JSON.parse(JSON.stringify(body ?? null).replaceAll(side.world.mark, "<mark>").replaceAll(side.calendarId, "<calendar>").replaceAll(side.user.userId, "<user>").replace(/"(requestId|timestamp|createdAt|updatedAt)":("[^"]*"|null)/g, '"$1":""').replace(/\b(c[a-z0-9]{24}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/g, "<id>")) as Json
const CUBA = { inputs: /^(America\/Havana|Cuba)$|"(America\/Havana|Cuba)\\?"/i, reason: "Blood reads the machine's time zone database, newer here than the one compiled into the reference: Cuba stops changing its clocks in 2026" }
const KINDS: Record<string, Kind> = {
  dates: {
    what: "readings of an instant",
    inputs: () => [...DATES, ...Array.from({ length: count }, date)],
    async ask(side, input, index) {
      const id = side.world.id(`date-${index}`)
      const made = await side.user.post("/api/events", { body: { ...event(side.world, side.calendarId, "date"), id, start: input, end: "9999-12-30T21:00:00.000Z" } })
      const until = await side.user.post("/api/events/recurring/validate", { body: { rule: { frequency: "daily", interval: 1, until: input } } })
      return [made.status, made.body?.start ?? made.body?.message ?? null, until.status, plain(side, until.body)]
    },
  },
  zones: {
    what: "time zone names with a weekly series over both clock changes",
    explained: CUBA,
    inputs: () => [...ZONES, ...ZONES.filter((_, i) => i % 5 === 0).flatMap((name) => [name.toLowerCase(), slip(name)]), "", " ", "+01:00", "-0330", "+1", "+24:00", "+23:59", "Etc/GMT+12", "Etc/GMT-14", "Etc/GMT+13", "local", "localtime", "posixrules", "Factory", "Europe/", "../UTC", "UTC\u0000"],
    async ask(side, input, index) {
      const id = side.world.id(`zone-${index}`)
      const made = await side.user.post("/api/events", { body: { ...event(side.world, side.calendarId, "zone"), id, start: "2026-02-01T01:30:00.000Z", end: "2026-02-01T02:30:00.000Z", timezone: input, recurrence: JSON.stringify({ frequency: "weekly", interval: 1, timezone: input }) } })
      return [made.status, made.status < 400 ? await starts(side, id, ["2026-02-01", "2026-11-30"]) : plain(side, made.body)]
    },
  },
  rules: {
    what: "repeat rules with their occurrences in three windows",
    explained: CUBA,
    inputs: () => Array.from({ length: count }, rule),
    async ask(side, input, index) {
      const wanted = JSON.parse(input) as { rule: string; zone: string; day: string; time: string; minutes: number }
      const id = side.world.id(`rule-${index}`)
      const start = `${wanted.day}T${wanted.time}:00.000Z`
      const made = await side.user.post("/api/events", { body: { ...event(side.world, side.calendarId, "rule"), id, start, end: new Date(Date.parse(start) + wanted.minutes * 60_000).toISOString(), timezone: wanted.zone, recurrence: wanted.rule } })
      if (made.status >= 400) return [made.status, plain(side, made.body)]
      const year = Number(wanted.day.slice(0, 4))
      return [made.status, made.body?.recurrence ?? null, await starts(side, id, [`${year}-01-01`, `${year}-12-31`], [`${year + 1}-02-20`, `${year + 1}-04-10`], [`${year + 4}-01-01`, `${year + 4}-12-31`])]
    },
  },
  icalendar: {
    what: "iCalendar files, as a mailed invitation and as an imported calendar",
    inputs: () => [...files, ...Array.from({ length: count }, calendarFile)],
    async ask(side, input) {
      const staged = await side.user.post("/api/events/invitations/import-ics", { body: { icsContent: input } })
      const stored = await side.world.sql`SELECT to_jsonb(e) - 'id' - 'created_at' - 'updated_at' - 'synced_at' - 'calendar_id' - 'parent_event_id' - 'recurring_event_id' AS row, (SELECT jsonb_agg(jsonb_build_array(p.email, p.display_name, p.role, p.status) ORDER BY p.email) FROM event_participant p WHERE p.event_id = e.id) AS people FROM calendar_event e ORDER BY e.external_id, e.start, e.title, e.end`
      await side.world.sql`DELETE FROM calendar_event`
      return [staged.status, plain(side, staged.body), plain(side, stored as unknown as Json)]
    },
  },
  json: {
    what: "JSON texts, well-formed and not, as the body of a new event",
    inputs: () => [...TOKENS, ...Array.from({ length: count }, json)],
    async ask(side, input, index) {
      const made = await side.user.post("/api/events", { raw: input.replace("<calendar>", side.calendarId).replace("<sealed>", "AAAA".repeat(12)).replace("<id>", side.world.id(`json-${index}`)), headers: { "content-type": "application/json" } })
      return [made.status, plain(side, made.body)]
    },
  },
}

/** When the series' occurrences start and end in each window, and then nothing of it is left. */
async function starts(side: Side, id: string, ...windows: [from: string, to: string][]): Promise<Json> {
  const found: Json[] = []
  for (const [from, to] of windows) {
    const answer = await side.user.get(`/api/events?start=${from}T00:00:00.000Z&end=${to}T00:00:00.000Z`)
    found.push(answer.status < 400 ? (answer.body.events as { start: string; end: string }[]).map((e) => `${e.start}/${e.end}`) : plain(side, answer.body))
  }
  await side.world.sql`DELETE FROM calendar_event WHERE id = ${id}`
  return found
}

interface Result { what: string; cases: number; ms: [rust: number, blood: number]; understood: number; explained: number; different: { input: string; differences: string[] }[] }
const results: Record<string, Result> = {}
const LANES_PER_KIND = 2
const jobs = Object.entries(KINDS).filter(([name]) => !values.only || values.only.split(",").includes(name)).flatMap(([name, kind]) => {
  const inputs = kind.inputs()
  const result: Result = (results[name] = { what: kind.what, cases: inputs.length, ms: [0, 0], understood: 0, explained: 0, different: [] })
  return Array.from({ length: LANES_PER_KIND }, (_, part) => async (lane: Lane) => {
    const worlds = worldsOf(lane, `values-${name}`)
    const sides = await Promise.all(worlds.map(async (world): Promise<Side> => (await world.clear(), { world, ...(await planner(world)) })))
    const [rust, blood] = sides as [Side, Side]
    for (let index = part; index < inputs.length; index += LANES_PER_KIND) {
      const input = inputs[index] as string
      const timed = async (side: Side, at: 0 | 1) => {
        const from = performance.now()
        const answer = await kind.ask(side, input, index)
        result.ms[at] += performance.now() - from
        return answer
      }
      const [left, right] = await Promise.all([timed(rust, 0), timed(blood, 1)])
      if (Array.isArray(left) && Number(left[0]) < 400) result.understood++
      const found = differences(left, right)
      if (found.length > 0 && kind.explained?.inputs.test(input)) result.explained++
      else if (found.length > 0) result.different.push({ input: input.slice(0, 4000), differences: found.slice(0, 10) })
      for (const world of worlds) world.exchanges.length = 0
    }
    await Promise.all(worlds.map((world) => world.close()))
  })
})
const started = performance.now()
await inLanes(values.backend, 6, jobs)
const seconds = Math.round((performance.now() - started) / 1000)
if (values.json) writeFileSync(values.json, `${JSON.stringify({ date: new Date().toISOString(), backend: values.backend, seed: Number(values.seed), seconds, results }, null, 1)}\n`)
for (const [name, { cases, understood, explained, different }] of Object.entries(results)) {
  console.log(`${name}: ${cases - explained - different.length} of ${cases} equal, ${explained} explained, ${understood} accepted`)
  for (const [group, items] of [...Map.groupBy(different, (d) => (d.differences[0] ?? "").replace(/\d+/g, "n").slice(0, 160))].sort((a, b) => b[1].length - a[1].length).slice(0, values.verbose ? 1000 : 12)) console.log(`  ${items.length}× ${group}\n      ${JSON.stringify(items[0]?.input.slice(0, 300))}\n      ${items[0]?.differences.slice(0, 2).join("\n      ").slice(0, 700)}`)
}
console.log(`values: seed ${values.seed}, ${seconds} s`)
process.exit(Object.values(results).some((r) => r.different.length > 0) ? 1 : 0)
