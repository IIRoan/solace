// How the server process behaves around requests: start, shutdown, aborted clients, lost connections, limits and logs. `BACKEND=rust` runs the same against the reference.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { SQL } from "bun"
import { readFileSync } from "node:fs"
import { connect } from "node:net"
import { join } from "node:path"
import { type Backend, LOCAL, backendBinary, backendEnv, databaseUrl, recreateDatabase, startBackend } from "../../scripts/lib"
import { World, authKey } from "../parity/harness"

const kind = process.env.BACKEND ?? "blood"
const port = Number(process.env.SOLACE_PROCESS_PORT ?? 16060)
const database = `solace_test_blood_process_${port}`
const start = (offset: number, migrate = true) => startBackend(kind, { port: port + offset, database, log: `process-${port + offset}.log`, migrate })
/** Stopped after the tests, whatever failed. */
const children: Bun.Subprocess[] = []
let server: Backend
let world: World
let ada: Awaited<ReturnType<World["account"]>>

beforeAll(async () => {
  recreateDatabase(database)
  server = await start(0)
  world = new World(server.url, database, "process", new Date())
  ada = await world.account("ada")
}, 60_000)
afterAll(async () => {
  for (const child of children) child.kill("SIGKILL")
  await world?.close()
  await server?.stop()
})

const headers = () => ({ "content-type": "application/json", origin: "http://localhost:4100", "x-solace-encryption-version": "2", "x-solace-account-key-version": "2", cookie: [...ada.cookies].map(([n, v]) => `${n}=${v}`).join("; ") })
const settings = (url: string, signal?: AbortSignal) => fetch(`${url}/api/settings`, { method: "PUT", headers: headers(), body: JSON.stringify({ timeFormat: "12h" }), signal })
const waiting = async () => Number((await world.sql`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)[0].n)
const until = async (ready: () => Promise<boolean>) => {
  for (let i = 0; i < 200; i++) {
    if (await ready()) return
    await Bun.sleep(25)
  }
  throw new Error("waited five seconds in vain")
}
/** Holds the account's settings row, so that a request writing it waits. */
async function holdSettings() {
  await settings(server.url)
  const sql = new SQL(databaseUrl(database), { max: 1 })
  const held = await sql.reserve()
  await held`BEGIN`
  await held`SELECT 1 FROM user_settings WHERE user_id = ${ada.userId} FOR UPDATE`
  return async () => {
    await held`COMMIT`
    held.release()
    await sql.close()
  }
}

test("serving waits until the release step has migrated", async () => {
  const empty = `${database}_empty`
  recreateDatabase(empty)
  const env = { PATH: process.env.PATH ?? "", ...backendEnv({ port: port + 1, database: empty }) }
  const child = Bun.spawn([backendBinary(kind), "serve"], { env, stdout: "ignore", stderr: "ignore" })
  const healthy = () => fetch(`http://localhost:${port + 1}/api/health`).then((r) => r.ok, () => false)
  await Bun.sleep(700)
  expect(child.exitCode).toBeNull()
  expect(await healthy()).toBe(false)
  expect(Bun.spawnSync([backendBinary(kind), "migrate"], { env, stdout: "ignore", stderr: "ignore" }).exitCode).toBe(0)
  await until(healthy)
  child.kill("SIGTERM")
  expect(await child.exited).toBe(0)
}, 30_000)

/** Starts the process with `command` on an unmigrated database that holds an account due for deletion and a feed due for a sync once migrated. */
function launch(offset: number, command: string[], options: { env?: Record<string, string>; migrate: boolean }) {
  const name = `${database}_jobs_${offset}`
  recreateDatabase(name)
  const env = { PATH: process.env.PATH ?? "", ...backendEnv({ port: port + offset, database: name }), RUST_LOG: "info", ...options.env }
  const release = () => expect(Bun.spawnSync([backendBinary(kind), "migrate"], { env, stdout: "ignore", stderr: "ignore" }).exitCode).toBe(0)
  if (options.migrate) release()
  const log = join(LOCAL, "logs", `process-${port + offset}.log`)
  const child = Bun.spawn([backendBinary(kind), ...command], { env, stdout: Bun.file(log), stderr: Bun.file(log) })
  children.push(child)
  const sql = new SQL(databaseUrl(name), { max: 2 })
  const one = async (query: Promise<{ found: boolean }[]>) => query.then((rows) => rows[0]?.found === true, () => false)
  return {
    child,
    sql,
    release,
    url: `http://localhost:${port + offset}`,
    seed: async () => {
      for (const id of ["leaving", "staying"]) await sql`INSERT INTO "user"(id, name, email, email_verified, created_at, updated_at) VALUES (${id}, 'Test', ${`${id}@solace.test`}, true, now(), now())`
      await sql`INSERT INTO calendar(id, name, color, user_id, encrypted_name, created_at, updated_at) VALUES ('feed', '', 'blue', 'staying', 'sealed', now(), now())`
      await sql`INSERT INTO calendar_subscription(id, name, url, user_id, calendar_id, created_at, updated_at) VALUES ('feed', 'Feed', 'http://127.0.0.1:1/feed.ics', 'staying', 'feed', now(), now())`
      await sql`INSERT INTO account_deletion(user_id) VALUES ('leaving')`
    },
    deleted: () => one(sql`SELECT NOT EXISTS(SELECT 1 FROM "user" WHERE id = 'leaving') AS found`),
    synced: () => one(sql`SELECT EXISTS(SELECT 1 FROM calendar_sync_log WHERE subscription_id = 'feed' AND completed_at IS NOT NULL) AS found`),
    monitored: () => one(sql`SELECT EXISTS(SELECT 1 FROM mail_policy_monitor WHERE last_pass_at IS NOT NULL) AS found`),
    stop: async () => {
      const asked = Date.now()
      child.kill("SIGTERM")
      const code = await child.exited
      await sql.close()
      return { code, quick: Date.now() - asked < 12_000 }
    },
  }
}
const soon = async (ready: () => Promise<boolean>) => {
  for (let i = 0; i < 16; i++) await until(ready).then(() => (i = 16), () => undefined)
  expect(await ready()).toBe(true)
}

test("the jobs process waits for the release, deletes and syncs, answers nothing and stops cleanly", async () => {
  const jobs = launch(3, ["jobs"], { migrate: false })
  await Bun.sleep(700)
  expect(jobs.child.exitCode).toBeNull()
  jobs.release()
  await jobs.seed()
  await soon(jobs.deleted)
  await soon(jobs.synced)
  expect(await jobs.monitored()).toBe(false)
  expect(await fetch(`${jobs.url}/api/health`).then(() => true, () => false)).toBe(false)
  expect(await jobs.stop()).toEqual({ code: 0, quick: true })
}, 120_000)

test("a job that cannot finish leaves the others running, and a lost database none of them stopped", async () => {
  // A mail server that does not answer keeps the deletion pending and the monitoring pass incomplete.
  const jobs = launch(4, ["jobs"], { migrate: true, env: { STALWART_BASE_URL: "http://127.0.0.1:1", MAIL_MAINTENANCE_ENABLED: "true" } })
  await jobs.seed()
  await soon(jobs.monitored)
  await soon(jobs.synced)
  expect(await jobs.deleted()).toBe(false)
  await jobs.sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`.catch(() => undefined)
  await Bun.sleep(500)
  expect(jobs.child.exitCode).toBeNull()
  expect(await jobs.stop()).toEqual({ code: 0, quick: true })
}, 120_000)

test("without a command one process migrates, serves and runs the jobs", async () => {
  const all = launch(5, [], { migrate: false })
  await soon(() => fetch(`${all.url}/api/health`).then((r) => r.ok, () => false))
  await all.seed()
  await soon(all.synced)
  expect(await all.stop()).toEqual({ code: 0, quick: true })
}, 120_000)

test("an unknown command is refused with the known ones", () => {
  const { exitCode, stderr } = Bun.spawnSync([backendBinary(kind), "unknown"], { env: { PATH: process.env.PATH ?? "", ...backendEnv({ port, database }) }, stdout: "ignore", stderr: "pipe" })
  expect(exitCode).toBe(1)
  expect(stderr.toString()).toContain("jobs")
})

test("a shutdown finishes the request in flight, then exits cleanly", async () => {
  const second = await start(2, false)
  const release = await holdSettings()
  const answer = settings(second.url)
  await until(async () => (await waiting()) > 0)
  const stopped = second.stop()
  await Bun.sleep(300)
  await release()
  expect((await answer).status).toBe(200)
  expect(await stopped).toBe(0)
  expect(await fetch(`${second.url}/api/health`).then(() => true, () => false)).toBe(false)
}, 30_000)

test("clients that hang up leave the server and its connections usable", async () => {
  const release = await holdSettings()
  const gone = Array.from({ length: 6 }, () => {
    const controller = new AbortController()
    const answer = settings(server.url, controller.signal).catch(() => "aborted")
    setTimeout(() => controller.abort(), 300)
    return answer
  })
  expect(await Promise.all(gone)).toEqual(Array(6).fill("aborted"))
  await release()
  expect((await settings(server.url)).status).toBe(200)
  await until(async () => (await waiting()) === 0)
}, 30_000)

test("requests recover after PostgreSQL drops every connection", async () => {
  await world.sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`.catch(() => undefined)
  await Bun.sleep(100)
  const read = async () => (await fetch(`${server.url}/api/settings`, { headers: headers() })).status
  // Neither backend probes a pooled connection first, so each dead one costs one request.
  for (let i = 0; i < 20 && (await read()) !== 200; i++);
  expect(await Promise.all(Array.from({ length: 20 }, read))).toEqual(Array(20).fill(200))
}, 30_000)

test("simultaneous sign-ups for one address create one account", async () => {
  const email = world.email("race")
  await world.sql`INSERT INTO invite(id, token, email, status, invited_by_id, expires_at, claimed_for_email, claimed_at, created_at, updated_at)
    VALUES ('race', 'race', ${email}, 'claimed', 'root', now() + interval '1 day', ${email}, now(), now(), now())`
  const answers = await Promise.all(
    Array.from({ length: 4 }, () => fetch(`${server.url}/api/auth/sign-up/email`, { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:4100" }, body: JSON.stringify({ name: "race", email, password: authKey("race") }) })),
  )
  expect(answers.filter((a) => a.status === 200).length).toBe(1)
  expect(Number((await world.sql`SELECT count(*) AS n FROM "user" WHERE email = ${email}`)[0].n)).toBe(1)
}, 30_000)

test("parallel writes on more requests than connections all land", async () => {
  const create = (i: number) => fetch(`${server.url}/api/categories`, { method: "POST", headers: headers(), body: JSON.stringify({ color: "blue", encryptedName: `sealed-${i}`, encryptionKeyVersion: 1 }) })
  const answers = await Promise.all(Array.from({ length: 40 }, (_, i) => create(i)))
  expect(answers.map((a) => a.status)).toEqual(Array(40).fill(200))
  expect(Number((await world.sql`SELECT count(*) AS n FROM event_category WHERE user_id = ${ada.userId}`)[0].n)).toBe(40)
}, 30_000)

test("a burst of mail queues instead of exceeding what the mail server allows one account", async () => {
  let [now, most, calls] = [0, 0, 0]
  const mail = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch() {
      calls++
      most = Math.max(most, ++now)
      await Bun.sleep(250)
      now--
      return new Response("", { status: 500 })
    },
  })
  const at = `http://127.0.0.1:${mail.port}`
  const busy = await startBackend(kind, { port: port + 6, database, migrate: false, log: `process-${port + 6}.log`, env: { STALWART_BASE_URL: at, STALWART_JMAP_URL: at } })
  const invitation = (i: number) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//Test//EN", "METHOD:REQUEST", "BEGIN:VEVENT", `UID:burst-${i}@example.com`, "DTSTAMP:20260101T000000Z", "DTSTART:20260610T090000Z", "DTEND:20260610T100000Z", "SUMMARY:Lunch", "ORGANIZER;CN=Olga:mailto:olga@example.com", `ATTENDEE:mailto:${ada.email}`, "END:VEVENT", "END:VCALENDAR", ""].join("\r\n")
  const answers = await Promise.all(Array.from({ length: 48 }, (_, i) => fetch(`${busy.url}/api/events/invitations/decline-ics`, { method: "POST", headers: headers(), body: JSON.stringify({ icsContent: invitation(i) }) }).then((r) => r.status)))
  await busy.stop()
  await mail.stop(true)
  expect(new Set(answers)).toEqual(new Set([200]))
  expect(calls).toBeGreaterThanOrEqual(48)
  expect(most).toBe(16)
}, 30_000)

test("a mail server that never answers leaves room for everything else", async () => {
  const mail = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: () => new Promise<Response>(() => undefined) })
  const at = `http://127.0.0.1:${mail.port}`
  const busy = await startBackend(kind, { port: port + 7, database, migrate: false, log: `process-${port + 7}.log`, env: { STALWART_BASE_URL: at, STALWART_JMAP_URL: at } })
  const gone = new AbortController()
  const waiting = Array.from({ length: 100 }, () => fetch(`${busy.url}/api/mail/jmap/jmap/session`, { headers: { authorization: "Bearer synthetic" }, signal: gone.signal }).then((r) => r.status, () => 0))
  await Bun.sleep(500)
  for (let i = 0; i < 20; i++) expect((await fetch(`${busy.url}/api/calendars`, { headers: headers(), signal: AbortSignal.timeout(2000) })).status).toBe(200)
  gone.abort()
  const answers = await Promise.all(waiting)
  expect(answers.every((status) => status === 0 || status === 503)).toBe(true)
  await mail.stop(true)
  await busy.stop()
}, 30_000)

test("a body over the limit is refused and a stalled one blocks nobody", async () => {
  const send = (size: number) => fetch(`${server.url}/api/categories`, { method: "POST", headers: headers(), body: JSON.stringify({ color: "blue", encryptedName: "x".repeat(size) }) }).then(async (r) => (await r.json()).error)
  expect(await send(4_400_000)).toBe("Validation Error")
  expect(await send(4_600_000)).toBe("Parse Error")
  const stalled = Array.from({ length: 20 }, () => {
    const socket = connect(port, "127.0.0.1")
    socket.on("error", () => undefined)
    socket.write("POST /api/categories HTTP/1.1\r\nhost: localhost\r\ncontent-type: application/json\r\ncontent-length: 1000\r\n\r\n{")
    return socket
  })
  await Bun.sleep(200)
  expect((await fetch(`${server.url}/api/health`)).status).toBe(200)
  for (const socket of stalled) socket.destroy()
}, 30_000)

test("the log names no address, secret or content", async () => {
  await fetch(`${server.url}/api/auth/sign-in/email`, { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:4100" }, body: JSON.stringify({ email: ada.email, password: authKey("wrong") }) })
  await fetch(`${server.url}/api/profiles/lookup`, { method: "POST", headers: headers(), body: JSON.stringify({ emails: [ada.email] }) })
  const log = readFileSync(join(LOCAL, "logs", `process-${port}.log`), "utf8")
  for (const secret of [ada.email, authKey("ada"), "sealed-1", ...ada.cookies.values()]) expect(log.includes(secret)).toBe(false)
})
