// Random hostile requests to every documented operation. A failed assertion ends a whole Blood process, so staying alive is the claim; `HOSTILE_SEED` repeats a run and `BACKEND=rust` sends the same to the reference.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { connect } from "node:net"
import { bloodRoutes } from "../../scripts/inventory"
import { type Backend, psql, recreateDatabase, startBackend } from "../../scripts/lib"
import { type Client, type Json, World, authKey } from "../parity/harness"
import { type Operation, bodyOf, operations, sample } from "../parity/probes"
import { DATES, DEEP, RULES, randomizer } from "../parity/random"
import { REACHES_OUT } from "../parity/scenarios"
import { event, planner } from "../parity/scenarios/calendars"

const kind = process.env.BACKEND ?? "blood"
const seed = Number(process.env.HOSTILE_SEED ?? Date.now() % 1_000_000)
const rounds = Number(process.env.HOSTILE_ROUNDS ?? 40)
const port = Number(process.env.SOLACE_PROCESS_PORT ?? 16060) + 8
const database = `solace_test_blood_hostile_${port}`
let server: Backend
let world: World
let user: Client
let ids: string[]

const { random, pick, mutate, parameter } = randomizer(seed, () => ids)

async function send(operation: Operation) {
  const path = operation.path.replace(/\{[^}]+\}/g, parameter)
  const query = ((operation.definition.parameters ?? []) as { in: string; name: string }[]).filter((p) => p.in === "query" && random() < 0.8).map((p) => `${p.name}=${/start|end|date/i.test(p.name) ? encodeURIComponent(pick(DATES)) : parameter()}`)
  const schema = bodyOf(operation)
  const raw = !schema ? undefined : random() < 0.03 ? DEEP : JSON.stringify(mutate(sample(schema, 0, true), pick([0.02, 0.1, 0.3])))
  const label = `${operation.id} ${path}${query.length ? `?${query.join("&")}` : ""} ${(raw ?? "").slice(0, 400)}`
  const answer = await user.call(operation.method, `${path}${query.length ? `?${query.join("&")}` : ""}`, { raw, headers: { "content-type": "application/json" }, label })
  return { label, status: answer.status }
}

beforeAll(async () => {
  recreateDatabase(database)
  // Every request from this address counts on one row, so each would wait for the disk in turn.
  psql("postgres", `ALTER DATABASE ${database} SET synchronous_commit = off`)
  server = await startBackend(kind, { port, database, log: `hostile-${port}.log` })
  world = new World(server.url, database, "hostile", new Date())
  await world.sql.unsafe(`CREATE FUNCTION never_limited() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.count := 1; RETURN NEW; END $$;
    CREATE TRIGGER never_limited BEFORE INSERT OR UPDATE ON rate_limit FOR EACH ROW EXECUTE FUNCTION never_limited()`)
  const made = await planner(world)
  user = made.user
  const series = await user.post("/api/events", { body: event(world, made.calendarId, "event", { start: "2026-03-29T07:00:00.000Z", end: "2026-03-29T08:00:00.000Z", recurrence: JSON.stringify({ frequency: "daily", interval: 1, count: 40 }) }) })
  expect(series.status).toBe(200)
  ids = [made.calendarId, world.id("event"), `${world.id("event")}_2026-03-30`, "0".repeat(32), "unknown"]
}, 60_000)
afterAll(async () => {
  await world?.close()
  await server?.stop()
})

/** Would end the account, leave this machine or, as the live mail stream does, never end. */
const SKIPPED = new Set([...REACHES_OUT, "deleteAccount", "bootstrapMailAccount", "streamMailEvents"])

test(`random requests to every operation never end the process (seed ${seed})`, async () => {
  const failures = new Set<string>()
  const statuses: Record<number, number> = {}
  for (let round = 0; round < rounds; round++) {
    const answers = await Promise.all(operations.filter((o) => !SKIPPED.has(o.id)).map(send))
    for (const { label, status } of answers) {
      statuses[status] = (statuses[status] ?? 0) + 1
      if (status === 500) failures.add(label)
    }
    world.exchanges.length = 0
    expect((await fetch(`${server.url}/api/health`)).status).toBe(200)
  }
  console.log(`answers by status: ${JSON.stringify(statuses)}`)
  // Both answer 500 to unreadable search dates and to a zero byte, which PostgreSQL does not store.
  const known = (label: string) => /^searchEvents .*startDate=.*endDate=/.test(label) || /%00|\\u0000/.test(label)
  expect([...failures].filter((label) => !known(label))).toEqual([])
}, 600_000)

/** Texts of every shape a handler takes apart; each gets a two-byte character at every position. */
const SHAPED = {
  date: ["2026-01-05T09:00:00.000+01:00", "-000001-01-01T00:00:00Z"],
  zone: ["(UTC+01:00) Paris", "UTC+01:00", "Europe/Amsterdam"],
  rule: [JSON.stringify(RULES[1]), "RRULE:FREQ=MONTHLY;BYDAY=-1SU,2MO;UNTIL=20300101T000000Z"],
  ics: ["BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:a@b\r\nDTSTART;TZID=\"Paris\":20260105T090000\r\nDURATION:PT1H\r\nRRULE:FREQ=WEEKLY;BYDAY=2MO\r\nORGANIZER;CN=\"O\":mailto:o@b.c\r\nEND:VEVENT\r\nEND:VCALENDAR"],
  link: ["https://example.invalid:443/a%20b?c=d#e", "solace://auth/callback?x=1", "/calendar?x=1#y"],
  text: ["MAILTO:Ada <ada@solace.test>", "ak1:AAAAAAAAAAAAAAAAAAAAAA==", "enc1.AAAA.BBBB", "0123456789abcdef0123456789abcdef_2026-03-30T07:00:00.000Z"],
}
const shapesFor = (name: string): string[] =>
  /ics/i.test(name) ? SHAPED.ics : /zone/i.test(name) ? SHAPED.zone : /rule|recurrence/i.test(name) ? SHAPED.rule : /url|link|redirect|uri/i.test(name) ? SHAPED.link : /date|start|end|until/i.test(name) || /at$/i.test(name) ? SHAPED.date : SHAPED.text
const spoiled = (text: string) => Array.from({ length: text.length + 1 }, (_, at) => `${text.slice(0, at)}é${text.slice(at)}`)

/** Every text leaf of a body, with a function that writes the body with that leaf replaced. */
function leaves(base: Json, rebuild: (value: Json) => Json = (v) => v, name = ""): { name: string; put: (value: Json) => Json }[] {
  if (typeof base === "string") return [{ name, put: rebuild }]
  if (Array.isArray(base)) return base.flatMap((item, i) => leaves(item, (v) => rebuild(base.map((other, j) => (i === j ? v : other))), name))
  if (base && typeof base === "object") return Object.entries(base).flatMap(([key, item]) => leaves(item, (v) => rebuild({ ...base, [key]: v }), key))
  return []
}

/** The passwords are refused before they are hashed, which takes most of a second in a development build. */
const AUTH_BODY = { email: "ada@solace.test", name: "Ada", password: "x", currentPassword: "x", newPassword: "x", callbackURL: "/calendar", redirectTo: "/calendar", errorCallbackURL: "/x", newUserCallbackURL: "/y", image: "x", token: "x", id: "x", recoveryAuthKey: "x", expoOrigin: "solace://", response: { id: "x", rawId: "x", type: "public-key", response: { clientDataJSON: "x", attestationObject: "x", authenticatorData: "x", signature: "x", userHandle: "x" } } }
const HEADERS: Record<string, string> = { authorization: "Bearer np1.AAAA.BBBB", cookie: "solace.session_token=AAAA.BBBB%3D; a=\"b\"", origin: "http://localhost:4100", referer: "http://localhost:4100/a?b#c", "expo-origin": "solace://", host: "localhost:4100", "content-type": "application/json; charset=utf-8", "x-real-ip": "::ffff:203.0.113.1", "x-request-id": "0123456789abcdef", "x-signature": "AAAA=", "x-solace-encryption-version": "2" }

test("a character of two bytes at any position of any text is refused or stored, never fatal", async () => {
  const sending: (() => Promise<unknown>)[] = []
  const post = (method: string, path: string, body: Json | undefined, headers: Record<string, string> = {}) =>
    sending.push(() => fetch(`${server.url}${path}`, { method, headers: { ...HEADERS, authorization: "", cookie: [...user.cookies].map(([n, v]) => `${n}=${v}`).join("; "), "x-solace-account-key-version": "2", ...headers }, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" }).then((r) => r.arrayBuffer()))
  for (const operation of operations.filter((o) => !SKIPPED.has(o.id))) {
    const plain = operation.path.replace(/\{[^}]+\}/g, ids[1] ?? "")
    const schema = bodyOf(operation)
    const base = schema ? sample(schema, 0, true) : undefined
    if (base !== undefined) for (const { name, put } of leaves(base)) for (const shape of shapesFor(name)) for (const text of spoiled(shape)) post(operation.method, plain, put(text))
    for (const p of (operation.definition.parameters ?? []) as { in: string; name: string }[]) {
      const shapes = p.in === "query" ? shapesFor(p.name) : p.in === "path" ? [ids[2] ?? "", "A".repeat(20)] : []
      for (const text of shapes.flatMap(spoiled)) post(operation.method, p.in === "query" ? `${plain}?${p.name}=${encodeURIComponent(text)}` : operation.path.replace(`{${p.name}}`, encodeURIComponent(text)).replace(/\{[^}]+\}/g, "x"), base)
    }
  }
  const hidden = bloodRoutes().filter((r) => r.path.startsWith("/api/auth/") && !/\*|sign-out|revoke|delete-user|recovery\/complete/.test(r.path))
  for (const { method, path } of hidden) {
    if (method === "POST") for (const { name, put } of leaves(AUTH_BODY)) for (const text of [...SHAPED.text, ...shapesFor(name)].flatMap(spoiled)) post(method, path, put(text))
    else for (const text of SHAPED.link.flatMap(spoiled)) post(method, `${path}?token=${encodeURIComponent(text)}&error=${encodeURIComponent(text)}&callbackURL=${encodeURIComponent(text)}`, undefined)
  }
  for (const text of spoiled("/a?b=c#d")) post("POST", "/api/auth/sign-in/email", { email: "nobody@solace.test", password: authKey("nobody"), callbackURL: text })
  for (const path of ["/api/categories", "/api/auth/get-session", "/api/auth/sign-in/email", "/api/push/mail-preview", "/api/mail/jmap", "/api/mail/jmap/session", "/api/internal/stalwart/webhook", "/api/internal/stalwart/admin-access"]) {
    for (const [name, value] of Object.entries(HEADERS)) for (const text of spoiled(value)) for (const method of ["GET", "POST"]) post(method, path, method === "POST" ? { email: "a@solace.test", password: "x", notificationJobId: "x" } : undefined, { [name]: text })
  }
  console.log(`${sending.length} requests`)
  let next = 0
  await Promise.all(Array.from({ length: 24 }, async () => { while (next < sending.length) await sending[next++]?.() }))
  expect((await fetch(`${server.url}/api/health`)).status).toBe(200)
}, 1_200_000)

test("malformed HTTP is refused without taking the process along", async () => {
  const requests = [
    "GARBAGE\r\n\r\n", "GET / HTTP/9.9\r\n\r\n", "GET  /api/health HTTP/1.1\r\n\r\n", "GET /%zz%00 HTTP/1.1\r\nhost: x\r\n\r\n", "GET /api/health HTTP/1.1\r\n\r\n", "\u0000\u0001\u0002",
    "POST /api/categories HTTP/1.1\r\nhost: x\r\ncontent-length: -1\r\n\r\n", "POST /api/categories HTTP/1.1\r\nhost: x\r\ncontent-length: 99999999999999999999\r\n\r\n",
    "POST /api/categories HTTP/1.1\r\nhost: x\r\ncontent-length: 5\r\ntransfer-encoding: chunked\r\n\r\n0\r\n\r\n", "POST /api/categories HTTP/1.1\r\nhost: x\r\ntransfer-encoding: chunked\r\n\r\nFFFFFFFFFFFFFFFFF\r\n",
    `GET /api/health HTTP/1.1\r\nhost: x\r\n${"a: b\r\n".repeat(5_000)}\r\n`, `GET /${"a".repeat(100_000)} HTTP/1.1\r\nhost: x\r\n\r\n`, "GET /api/health HTTP/1.1\r\nhost: x\r\ncookie: ;;==;%%%;\u0000\r\n\r\n", "PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n",
  ]
  await Promise.all(
    requests.map(
      (request) =>
        new Promise<void>((done) => {
          const socket = connect(port, "127.0.0.1", () => socket.end(request, "latin1"))
          socket.on("error", () => done()).on("close", () => done()).on("data", () => undefined)
          setTimeout(() => socket.destroy(), 3_000)
        }),
    ),
  )
  expect((await fetch(`${server.url}/api/health`)).status).toBe(200)
}, 30_000)
