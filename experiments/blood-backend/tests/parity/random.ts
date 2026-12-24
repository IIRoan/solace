// Random values from a seed: hostile ones, and legal-looking bodies with a few places replaced.
import type { Json } from "./harness"
import { sealed } from "./scenarios/calendars"

export const DATES = ["2026-03-29T01:30:00.000Z", "2026-10-25T00:30:00.000Z", "0001-01-01T00:00:00.000Z", "9999-12-31T23:59:59.999Z", "+275760-09-13T00:00:00.000Z", "-000001-01-01T00:00:00.000Z", "2026-02-30T00:00:00.000Z", "2024-02-29T00:00:00.000Z", "2016-12-31T23:59:60.000Z", "1969-12-31T23:59:59.999Z", "2026-01-05", "2026-01-05T09:00:00+14:00", "2026-01-05T09:00:00-99:99", "Mon, 05 Jan 2026 09:00:00 GMT", "NaN"]
export const TEXTS = ["", " ", "\u0000", "a\u0000b", "\ud800", "é\u0301ﬁſẞİ", "👩‍👩‍👧‍👦".repeat(50), "\u202Eabc\u2066", "'; DROP TABLE \"user\"; --", "%s%n%x", "${1}", "\\", "\r\nSet-Cookie: a=b", "../../etc/passwd", "a@b", "ada@solace.test", "https://missing.invalid/feed.ics", "Europe/Amsterdam", "Etc/GMT+12", "+14:00", "UTC", "#ff00ff", "blue", "AAAA", "=", "enc1.", "0".repeat(300), "\t\u00a0\u2003", "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:99999999T999999Z\r\nRRULE:FREQ=SECONDLY;INTERVAL=0;COUNT=-1\r\nEND:VEVENT", "BEGIN:VCALENDAR\nMETHOD:REQUEST\nBEGIN:VEVENT\nUID:\nDTSTART;TZID=\"\":20260229T250000\nDURATION:-P99999999999W\nEND:VEVENT\nEND:VCALENDAR"]
const NUMBERS = [0, -0, 1, -1, 0.1, 1e308, -1e308, 5e-324, 2 ** 31, -(2 ** 31) - 1, 2 ** 53, 2 ** 63, 1e21]
export const RULES: Json[] = [{ frequency: "daily", interval: 1e9 }, { frequency: "monthly", interval: 1, byMonthDay: [31, -1, 0] }, { frequency: "yearly", interval: 1, byMonth: [2], byMonthDay: [29] }, { frequency: "weekly", interval: 1, byWeekDay: [], count: 0 }, { frequency: "daily", interval: 1, until: "0001-01-01T00:00:00.000Z" }, { frequency: "weekly", interval: 1, byWeekDay: [0, 1, 2, 3, 4, 5, 6], count: 100_000 }]
/** Deeper than any parser should follow. */
export const DEEP = `${"[".repeat(20_000)}${"]".repeat(20_000)}`

/** Mulberry32 behind it, so the same seed always makes the same requests; `ids` may grow while it is in use. */
export function randomizer(seed: number, ids: () => readonly string[]) {
  let state = seed
  function random() {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)] as T

  function value(depth = 0): Json {
    const roll = random()
    if (roll < 0.3) return pick(TEXTS)
    if (roll < 0.45) return pick(DATES)
    if (roll < 0.6) return pick(NUMBERS)
    if (roll < 0.7) return pick([true, false, null])
    if (roll < 0.78) return random() < 0.7 ? JSON.stringify(pick(RULES)) : (pick(RULES))
    if (roll < 0.84) return pick(ids())
    if (roll < 0.88) return sealed("hostile")
    if (depth > 3) return null
    if (roll < 0.94) return Array.from({ length: Math.floor(random() * 6) }, () => value(depth + 1))
    return Object.fromEntries(Array.from({ length: Math.floor(random() * 5) }, () => [pick([...TEXTS, "id", "start", "end", "__proto__", "constructor"]), value(depth + 1)]))
  }

  /** A legal-looking body with a few places replaced. */
  function mutate(base: Json, chance: number, depth = 0): Json {
    if (random() < chance) return value(depth)
    if (Array.isArray(base)) return base.map((item) => mutate(item, chance, depth + 1))
    if (base && typeof base === "object") return Object.fromEntries(Object.entries(base).map(([name, item]) => [name, /Id$|^id$/.test(name) && random() < 0.6 ? pick(ids()) : (/date|start|end|until/i.test(name) || /at$/i.test(name)) && random() < 0.6 ? pick(DATES) : /recurrence|rule/i.test(name) && random() < 0.7 ? JSON.stringify(pick(RULES)) : mutate(item, chance, depth + 1)]))
    return base
  }

  const parameter = () => (random() < 0.5 ? pick(ids()) : encodeURIComponent(pick(TEXTS.map((text) => text.replace(/[\ud800-\udfff]/g, "?")))) || "%00")

  return { random, pick, value, mutate, parameter }
}
