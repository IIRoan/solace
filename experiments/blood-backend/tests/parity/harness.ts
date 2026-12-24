// Runs one scenario against both backends and compares what they answered and what they stored.
import { SQL } from "bun"
import { createHash } from "node:crypto"
import { databaseUrl } from "../../scripts/lib"

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export interface Exchange {
  readonly label: string
  readonly route: string
  readonly status: number
  readonly headers: Record<string, string>
  readonly body: Json
}
export interface CallOptions {
  readonly body?: unknown
  readonly raw?: string | Uint8Array<ArrayBuffer> | FormData
  readonly headers?: Record<string, string>
  readonly label?: string
  /** Names the ids in an answer that another server minted, before it is recorded. */
  readonly named?: (body: any) => void
}
export interface Answer<T = any> {
  readonly status: number
  readonly body: T
  readonly headers: Headers
}
export interface Scenario {
  readonly name: string
  run(world: World): Promise<void>
}

/** Framing and time, which no client reads as part of the contract. */
const IGNORED_HEADERS = new Set(["date", "content-length", "connection", "transfer-encoding", "keep-alive", "server"])
const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)?$/
/** cuids, UUIDs, hex and alphanumeric tokens: what a server mints at random. */
const MINTED = /\b(c[a-z0-9]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32,128}|[A-Za-z0-9]{32})(?:\b|(?=_))|(?<=\/avatars\/|one-time-token:|^)(?=[\w-]*[A-Z])(?=[\w-]*[a-z])([\w-]{22}|[\w-]{32}|[\w-]{43})(?![\w-])/g
/** Salted hashes of the same secret never match. */
const SALTED = /\b(ak1|rk2:scrypt|scrypt):[0-9A-Za-z+/=_-]+:[0-9A-Za-z+/=_-]+/g
/** A signed credential names the session it was minted for. */
const SIGNED = /\bnp1\.[\w-]+\.[\w-]+/g

/** An instant the server took from its clock, as its distance from now; one a request chose is on a whole minute and stays. */
function instant(text: string) {
  const at = new Date(/(Z|[+-]\d\d:\d\d)$/.test(text) ? text : `${text}Z`)
  // Requests use whole minutes; now and the end of a session's fourteen days fall on one by chance.
  const near = (days: number) => Math.abs(at.getTime() - Date.now() - days * 86_400_000) < 600_000
  if (at.getTime() % 60_000 === 0 && !near(0) && !near(14)) return text
  const minutes = Math.round((at.getTime() - Date.now()) / 300_000) * 5
  return minutes === 0 ? "<now>" : `<now ${minutes > 0 ? "+" : "-"} ${Math.abs(minutes)} min>`
}

/** One backend's side of a scenario: its accounts, database and everything it answered. */
export class World {
  readonly exchanges: Exchange[] = []
  readonly sql: SQL
  /** Mail and other shared services see both backends, so each side's names carry its own mark. */
  readonly mark: string
  /** Also settles the order of lists that only random sequences leave open. */
  loose = false
  /** Wraps every request, for a script that measures them. */
  around: <T>(exchange: () => Promise<T>) => Promise<T> = (exchange) => exchange()
  private readonly minted = new Map<string, string>()
  private readonly sent = new Set<string>()
  private readonly aliases = new Map<string, string>()

  constructor(
    readonly url: string,
    database: string,
    readonly scenario: string,
    /** The shared start of the run, so that both sides send the same instants. */
    readonly now: Date,
  ) {
    this.sql = new SQL(databaseUrl(database), { max: 2 })
    this.mark = Bun.hash(`${url}${now.toISOString()}${scenario}`).toString(16).padStart(16, "0").slice(0, 10)
  }

  /** An id both sides choose alike, as clients do for the rows they create. */
  id(name: string) {
    const id = createHash("sha256").update(`${this.scenario}:${name}`).digest("hex").slice(0, 32)
    this.sent.add(id)
    return id
  }

  /** Gives an id of a shared service, which differs between the sides, a name they have in common. */
  alias(id: string, kind: string) {
    if (!this.aliases.has(id)) this.aliases.set(id, `<${kind} ${[...this.aliases.values()].filter((name) => name.startsWith(`<${kind} `)).length + 1}>`)
  }

  /** An instant `minutes` after the run's start, on a whole minute. */
  at(minutes: number) {
    return new Date(Math.floor(this.now.getTime() / 60_000) * 60_000 + minutes * 60_000).toISOString()
  }

  email(name: string) {
    return `${name}-${this.mark}@solace.test`
  }

  guest() {
    return new Client(this)
  }

  /** A signed-in account made through an invitation and the sign-up route. */
  async account(name: string) {
    const email = this.email(name)
    await this.sql`INSERT INTO "user"(id, name, email, email_verified, created_at, updated_at) VALUES ('root', 'Root', 'root@example.com', true, now(), now()) ON CONFLICT DO NOTHING`
    const invite = this.id(`invite-${name}`)
    await this.sql`INSERT INTO invite(id, token, email, status, invited_by_id, expires_at, claimed_for_email, claimed_at, created_at, updated_at)
      VALUES (${invite}, ${`token-${invite}`}, ${email}, 'claimed', 'root', now() + interval '1 day', ${email}, now(), now(), now())`
    const client = new Client(this)
    const answer = await client.post("/api/auth/sign-up/email", { body: { name, email, password: authKey(name) }, label: `sign up ${name}` })
    return Object.assign(client, { email, userId: String(answer.body?.user?.id ?? "") })
  }

  /** Replaces what is random or differs between the sides by a stable name. */
  stable(value: Json): Json {
    if (Array.isArray(value)) return value.map((item) => this.stable(item))
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [this.text(name), this.stable(item)]))
    return typeof value === "string" ? this.text(value) : value
  }

  text(value: string): string {
    const alias = this.aliases.get(value)
    if (alias) return alias
    const plain = value.replaceAll(this.mark, "<mark>").replaceAll(this.url, "<url>").replace(SALTED, "$1:<salted>").replace(SIGNED, "np1.<signed>").replace(/(?<=Try again in )(\d+)(?= seconds?\.)/, (left) => `<${Math.ceil(Number(left) / 60)} min>`)
    if (INSTANT.test(plain)) return instant(plain)
    return plain.replace(MINTED, (token) => {
      if (this.sent.has(token)) return token
      const known = this.minted.get(token)
      if (known) return known
      const name = `<id ${this.minted.size + 1}>`
      this.minted.set(token, name)
      return name
    })
  }

  /** How many random ids it has named; two sides that differ here number everything after differently. */
  get named() {
    return this.minted.size
  }

  record(exchange: Exchange) {
    this.exchanges.push(exchange)
  }

  /** Empties every table but the one the migrations fill. */
  async clear() {
    const names = (await this.tables()).filter((name) => name !== "mail_policy_monitor")
    await this.sql.unsafe(`TRUNCATE ${names.map((name) => `"${name}"`).join(", ")} CASCADE`)
  }

  private async tables() {
    const tables = (await this.sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`) as { table_name: string }[]
    return tables.map((t) => t.table_name).filter((name) => !/migrations$/.test(name))
  }

  /** Every row of every table, without order or the ids nothing answered. */
  async stored(): Promise<Record<string, string[]>> {
    const out: Record<string, string[]> = {}
    const answered = new Set(this.minted.values())
    for (const table of await this.tables()) {
      if (table === "rate_limit") continue
      const rows = (await this.sql.unsafe(`SELECT to_jsonb(t) AS row FROM "${table}" t`)) as { row: Json }[]
      out[table] = rows
        .map(({ row }) => JSON.stringify(this.stable(inOrder(typeof row === "string" ? (JSON.parse(row) as Json) : row, this.loose))).replace(/<id \d+>/g, (name) => (answered.has(name) ? name : "<id>")))
        .sort()
    }
    return out
  }

  async close() {
    await this.sql.end()
  }
}

/** What current Solace clients say about the encryption formats they open. */
const CURRENT_CLIENT = { "x-solace-encryption-version": "2", "x-solace-account-key-version": "2" }

/** A device: its cookies and its requests, each recorded for the comparison. */
export class Client {
  readonly cookies = new Map<string, string>()
  constructor(readonly world: World) {}

  get = (path: string, options: CallOptions = {}) => this.call("GET", path, options)
  post = (path: string, options: CallOptions = {}) => this.call("POST", path, options)
  put = (path: string, options: CallOptions = {}) => this.call("PUT", path, options)
  delete = (path: string, options: CallOptions = {}) => this.call("DELETE", path, options)

  async call(method: string, path: string, options: CallOptions = {}): Promise<Answer> {
    const headers = this.sending(options.headers)
    if (options.body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json")
    const [response, bytes] = await this.world.around(async () => {
      const answer = await fetch(`${this.world.url}${path}`, {
        method,
        headers,
        body: options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
        redirect: "manual",
      })
      return [answer, new Uint8Array(await answer.arrayBuffer())] as const
    })
    const cookies = response.headers.getSetCookie()
    for (const cookie of cookies) {
      const [pair = ""] = cookie.split(";")
      const at = pair.indexOf("=")
      if (/max-age=0/i.test(cookie)) this.cookies.delete(pair.slice(0, at))
      else this.cookies.set(pair.slice(0, at), pair.slice(at + 1))
    }
    const body = decoded(response.headers.get("content-type") ?? "", bytes)
    options.named?.(body)
    this.world.record({
      label: options.label ?? `${method} ${path}`.slice(0, 160),
      route: `${method} ${path.split("?")[0]}`,
      status: response.status,
      headers: this.headersOf(response.headers, cookies),
      body: this.world.stable(inOrder(body, this.world.loose)),
    })
    return { status: response.status, body, headers: response.headers }
  }

  /** The headers of a request from this device. */
  sending(own: Record<string, string> = {}) {
    const headers = new Headers({ origin: "http://localhost:4100", ...CURRENT_CLIENT, ...own })
    if (this.cookies.size > 0) headers.set("cookie", [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "))
    return headers
  }

  headersOf(headers: Headers, cookies: string[]) {
    const out: Record<string, string> = {}
    for (const [name, value] of headers) {
      if (IGNORED_HEADERS.has(name) || name === "set-cookie") continue
      out[name] = name === "server-timing" ? value.replace(/[\d.]+/g, "<n>") : name === "x-request-id" ? "<request>" : /retry-after$/.test(name) ? `<${Math.ceil(Number(value) / 60)} min>` : this.world.text(value)
    }
    cookies.forEach((cookie, index) => {
      const [pair = "", ...attributes] = cookie.split(";")
      const value = pair.slice(pair.indexOf("=") + 1)
      out[`set-cookie ${index}`] = [`${pair.slice(0, pair.indexOf("="))}=${value === "" ? "" : "<value>"}`, ...attributes.map((a) => a.trim().replace(/^expires=.*/i, "Expires=<date>"))].join("; ")
    })
    return out
  }
}

interface Tie { alike(a: Record<string, Json>, b: Record<string, Json>): boolean; by: string[] }
const same = (...names: string[]) => (a: Record<string, Json>, b: Record<string, Json>) => names.every((name) => a[name] === b[name])
/** Lists whose equal entries neither backend orders, so PostgreSQL's plan, a hash map or the millisecond of a write decides; `by` orders them here. */
const TIES: Record<string, Tie> = {
  events: { alike: (a, b) => same("trashedAt")(a, b) && (a.trashedAt !== undefined || a.start === b.start), by: ["eventId", "id"] },
  calendars: { alike: same("isDefault", "name"), by: ["createdAt"] },
  categories: { alike: same("name"), by: ["createdAt"] },
}
/** Random sequences also meet writes in the same millisecond, rows PostgreSQL moved and trash entries, whose SQL names no order; fixed scenarios never do. */
const ALSO_LOOSE: Record<string, Tie> = { ...TIES, corpus: { alike: () => true, by: ["id"] }, participants: { alike: () => true, by: ["email", "eventId"] } }
function settled(items: Json[], tie: Tie): Json[] {
  const fields = (item: Json | undefined) => (item && typeof item === "object" && !Array.isArray(item) ? (item as Record<string, Json>) : {})
  const rank = (item: Json) => tie.by.map((name) => String(fields(item)[name] ?? "")).join(" ")
  let run = 0
  return items
    .map((item, i) => ({ item, run: i > 0 && tie.alike(fields(items[i - 1]), fields(item)) ? run : ++run }))
    .sort((a, b) => a.run - b.run || rank(a.item).localeCompare(rank(b.item)))
    .map(({ item }) => item)
}

/** An answer with its ties settled. */
export function inOrder(value: Json, loose: boolean, key = ""): Json {
  const tie = (loose ? ALSO_LOOSE : TIES)[key]
  if (Array.isArray(value)) return (tie ? settled(value, tie) : value).map((item) => inOrder(item, loose))
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, inOrder(item, loose, loose && name === "events" && ("total" in value || "categories" in value || "exceptions" in value) ? "corpus" : name)]))
}

function decoded(type: string, bytes: Uint8Array): Json {
  if (/^(image|application\/octet-stream)/.test(type)) return `${bytes.length > 0 ? "binary" : "empty"} ${type}`
  const text = new TextDecoder().decode(bytes)
  if (!type.includes("json")) return text
  try {
    return JSON.parse(text) as Json
  } catch {
    return `not JSON: ${text.slice(0, 200)}`
  }
}

/** A well-formed synthetic auth key; the clients derive theirs from the password. */
export const authKey = (name: string) => `solace-ak1:${createHash("sha256").update(name).digest("base64url")}`

/** Differences the HTTP package forces on Blood; each is described in docs/limitations.md. */
export const ACCEPTED: { reason: string; matches: (exchange: Exchange, line: string) => boolean }[] = [
  { reason: "Blood's HTTP package always names a content type, also for an empty answer", matches: (exchange, line) => exchange.body === "" && line === 'header/content-type: only Blood answers "text/plain; charset=utf-8"' },
]

/** The paths at which two values differ, with both values. */
export function differences(rust: Json, blood: Json, at = ""): string[] {
  if (JSON.stringify(rust) === JSON.stringify(blood)) return []
  if (Array.isArray(rust) && Array.isArray(blood) && rust.length === blood.length) return rust.flatMap((item, i) => differences(item, blood[i] ?? null, `${at}/${i}`))
  if (rust && blood && typeof rust === "object" && typeof blood === "object" && !Array.isArray(rust) && !Array.isArray(blood)) {
    const [left, right] = [rust as Record<string, Json>, blood as Record<string, Json>]
    const found = [...new Set([...Object.keys(left), ...Object.keys(right)])].flatMap((key) => {
      if (!(key in right)) return [`${at}/${key}: only Rust answers ${JSON.stringify(left[key])?.slice(0, 160)}`]
      if (!(key in left)) return [`${at}/${key}: only Blood answers ${JSON.stringify(right[key])?.slice(0, 160)}`]
      return differences(left[key] ?? null, right[key] ?? null, `${at}/${key}`)
    })
    return found.length > 0 ? found : [`${at || "/"}: the same members in another order`]
  }
  return [`${at || "/"}: Rust ${JSON.stringify(rust)?.slice(0, 300)}, Blood ${JSON.stringify(blood)?.slice(0, 300)}`]
}
