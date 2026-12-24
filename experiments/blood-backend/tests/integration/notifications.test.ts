// The notifications process end to end: its own database, the shared Stalwart and a stand-in for Apple's push servers. `BACKEND=rust` runs the same against the reference.
// Neither binary can be pointed at another Apple, so it runs where the names lead to the stand-in and nothing but that, Postgres and Stalwart can be reached.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { SQL } from "bun"
import { createPublicKey, verify } from "node:crypto"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createSecureServer } from "node:http2"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { LOCAL, PG, RUST_TARGET, STALWART, backendBinary, backendEnv, databaseUrl, recreateDatabase, run, stalwartUrl } from "../../scripts/lib"

const kind = process.env.BACKEND ?? "blood"
const port = Number(process.env.SOLACE_NOTIFICATIONS_PORT ?? 16080)
const database = `solace_test_blood_notifications_${port}`
const command = kind === "rust" ? [join(RUST_TARGET, "release/solace-notifications"), "run"] : [backendBinary(kind), "notifications"]
const APPLE = ["api.push.apple.com", "api.sandbox.push.apple.com"]
const dir = mkdtempSync(join(tmpdir(), "solace-notifications-"))
const file = (name: string) => join(dir, name)

interface Push {
  readonly host: string
  readonly path: string
  readonly headers: Record<string, string>
  readonly body: Record<string, unknown>
}
const pushes: Push[] = []
const pushesTo = (token: string) => pushes.filter((push) => push.path === `/3/device/${token}`)
/** What the stand-in answers a device, by the start of its token; any other is accepted. */
const answers: Record<string, (host: string) => { status: number; reason: string } | undefined> = {
  gone: () => ({ status: 410, reason: "Unregistered" }),
  moved: (host) => (host === APPLE[0] ? { status: 400, reason: "BadDeviceToken" } : undefined),
}

const sql = new SQL(databaseUrl(database), { max: 2 })
const workers: { stop(): Promise<number>; keepLog(): void }[] = []
let apple: ReturnType<typeof createSecureServer>

/** Certificates and a push key of this run, the names the process resolves and a clock that can start later. */
function prepare() {
  const openssl = (...args: string[]) => run(["openssl", ...args], { quiet: true, cwd: dir })
  const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "2"]
  openssl("req", "-x509", ...ec, "-keyout", "ca.key", "-out", "ca.pem", "-subj", "/CN=Solace Test CA")
  openssl("req", "-x509", ...ec, "-CA", "ca.pem", "-CAkey", "ca.key", "-keyout", "apple.key", "-out", "apple.pem", "-subj", `/CN=${APPLE[0]}`,
    "-addext", `subjectAltName=${APPLE.map((name) => `DNS:${name}`).join(",")}`, "-addext", "basicConstraints=critical,CA:FALSE", "-addext", "extendedKeyUsage=serverAuth")
  openssl("genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256", "-out", "push.p8")
  writeFileSync(file("hosts"), `127.0.0.1 localhost ${APPLE.join(" ")}\n`)
  writeFileSync(file("nsswitch.conf"), "hosts: files\n")
  writeFileSync(file("clock.c"), `#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdlib.h>
#include <time.h>
int clock_gettime(clockid_t id, struct timespec *at) {
  static int (*real)(clockid_t, struct timespec *);
  if (!real) real = (int (*)(clockid_t, struct timespec *))dlsym(RTLD_NEXT, "clock_gettime");
  int result = real(id, at);
  const char *later = getenv("CLOCK_LATER_SECONDS");
  if (id == CLOCK_REALTIME && later) at->tv_sec += atol(later);
  return result;
}
`)
  run(["clang", "-shared", "-fPIC", "-O1", "-o", file("clock.so"), file("clock.c")], { quiet: true })
  mkdirSync(file("empty"))
}

/** The process `command` started below `pid`, past the sandbox around it. */
function innermost(pid: number): number | undefined {
  const children = readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim().split(" ").filter(Boolean).map(Number)
  for (const child of children) {
    const found = basename(readlinkSync(`/proc/${child}/exe`)) === basename(command[0]!) ? child : innermost(child)
    if (found) return found
  }
}

/** Starts the process; `later` moves its wall clock. */
function launch(offset: number, later = 0) {
  const own = port + offset
  const { DATABASE_URL, FRONTEND_URL, STALWART_BASE_URL, STALWART_JMAP_USERNAME, STALWART_JMAP_PASSWORD, EMAIL_FROM, EMAIL_FROM_NAME, MIGRATIONS_DIR } = backendEnv({ port: own, database }) as Record<string, string>
  const env = {
    PATH: process.env.PATH ?? "", PORT: String(own), DATABASE_URL: DATABASE_URL!, FRONTEND_URL: FRONTEND_URL!, STALWART_BASE_URL: STALWART_BASE_URL!, STALWART_JMAP_USERNAME: STALWART_JMAP_USERNAME!,
    STALWART_JMAP_PASSWORD: STALWART_JMAP_PASSWORD!, EMAIL_FROM: EMAIL_FROM!, EMAIL_FROM_NAME: EMAIL_FROM_NAME!, MIGRATIONS_DIR: MIGRATIONS_DIR!,
    APNS_KEY_ID: "KEY1234567", APNS_TEAM_ID: "TEAM123456", APNS_AUTH_KEY_FILE: file("push.p8"), RUST_LOG: "info", SSL_CERT_FILE: file("ca.pem"),
  }
  const reachable = [`443:${(apple.address() as AddressInfo).port}`, PG.port, STALWART.port].join(",")
  const network = ["pasta", "-q", "--host-lo-to-ns-lo", "-t", String(own), "-u", "none", "-T", reachable, "-U", "none", "--"]
  const files = [["hosts", "/etc/hosts"], ["nsswitch.conf", "/etc/nsswitch.conf"], ["ca.pem", "/etc/ssl/certs/ca-certificates.crt"]].flatMap(([from, to]) => ["--ro-bind", file(from!), realpathSync(to!)])
  const sandbox = ["bwrap", "--dev-bind", "/", "/", ...files, "--chdir", file("empty"), "--setenv", "LD_PRELOAD", file("clock.so"), "--setenv", "CLOCK_LATER_SECONDS", String(later), "--"]
  // SELinux lets pasta hand on open files under the temporary directory only; the end of the run copies the log.
  const log = file(`notifications-${kind}-${own}.log`)
  const child = Bun.spawn([...network, ...sandbox, ...command], { env, stdout: Bun.file(log), stderr: Bun.file(log) })
  const url = `http://127.0.0.1:${own}`
  const worker = {
    child,
    url,
    log: () => readFileSync(log, "utf8"),
    keepLog: () => { cpSync(log, join(LOCAL, "logs", basename(log))) },
    healthy: () => fetch(`${url}/health`).then((r) => r.ok, () => false),
    stop: async () => {
      const pid = child.exitCode === null ? innermost(child.pid) : undefined
      if (pid) process.kill(pid, "SIGTERM")
      return await child.exited
    },
  }
  workers.push(worker)
  return worker
}

async function until(what: string, ready: () => Promise<boolean> | boolean, seconds = 20) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await Bun.sleep(50)) if (await ready()) return
  throw new Error(`${what}: waited ${seconds} s in vain`)
}

/** A user with a calendar, and with `mailbox` that address as their own Solace mailbox. */
async function addUser(id: string, email: string, mailbox = false) {
  await sql`INSERT INTO "user"(id, name, email, updated_at) VALUES (${id}, 'Test', ${email}, now())`
  await sql`INSERT INTO calendar(id, name, color, user_id, updated_at) VALUES (${`cal-${id}`}, '', 'blue', ${id}, now())`
  if (mailbox) await sql`INSERT INTO mail_directory_entry(id, user_id, email, local_part, domain, stalwart_account_id, stalwart_domain_id, public_key_armored, public_key_fingerprint, updated_at) VALUES (${`box-${id}`}, ${id}, ${email}, 'test', 'solace.test', 'a', 'd', 'k', 'f', now())`
}
const addDevice = (user: string, token: string, bundle = "onl.solace.calendar") =>
  sql`INSERT INTO push_device(id, user_id, platform, bundle_id, environment, token, token_hash, updated_at) VALUES (${`device-${token}`}, ${user}, 'ios', ${bundle}, 'production', ${token}, ${`hash-${token}`}, now())`
/** An event in 15 minutes whose reminder was due a minute ago. */
async function addReminder(user: string, event: string) {
  await sql`INSERT INTO calendar_event(id, title, start, "end", user_id, calendar_id, updated_at) VALUES (${event}, '', timezone('UTC', now()) + interval '14 minutes', timezone('UTC', now()) + interval '44 minutes', ${user}, ${`cal-${user}`}, now())`
  await sql`INSERT INTO event_notification(id, event_id, notification_type, minutes_before, notification_time, notification_date_local, encrypted_display_title, encrypted_lead, created_at, updated_at) VALUES (${`reminder-${event}`}, ${event}, 'push', 15, timezone('UTC', now()) - interval '1 minute', '2026-01-01', 'v1.sealed.title', 'v1.sealed.lead', timezone('UTC', now()) - interval '1 hour', now())`
}
interface Job {
  readonly id: string
  readonly channel: string
  readonly status: string
  readonly attempts: number
  readonly last_error: string | null
  readonly wait: number
}
const jobsOf = async (user: string): Promise<Job[]> => sql`SELECT id, channel, status, attempts, last_error, extract(epoch FROM available_at - timezone('UTC', now()))::int AS wait FROM notification_job WHERE user_id = ${user} ORDER BY created_at, channel`
const count = async (query: Promise<{ n: string }[]>) => Number((await query)[0]!.n)

/** The noreply mailbox, which the test uses as a recipient too. */
async function jmap(calls: unknown[]) {
  const authorization = `Basic ${btoa(`noreply@solace.test:${STALWART.noreply}`)}`
  const session = await fetch(`${stalwartUrl}/jmap/session`, { headers: { authorization } }).then((r) => r.json()) as { primaryAccounts: Record<string, string> }
  const accountId = session.primaryAccounts["urn:ietf:params:jmap:mail"]
  const body = JSON.stringify({ using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"], methodCalls: calls.map((call, i) => { const [name, args] = call as [string, object]; return [name, { accountId, ...args }, String(i)] }) })
  const answer = await fetch(`${stalwartUrl}/jmap/`, { method: "POST", headers: { authorization, "content-type": "application/json" }, body }).then((r) => r.json()) as { methodResponses: [string, Record<string, unknown>, string][] }
  return answer.methodResponses.map(([, result]) => result)
}
interface Mail {
  readonly id: string
  readonly subject: string
  readonly messageId: string[]
  readonly from: { email: string; name: string }[]
  readonly bodyValues: Record<string, { value: string }>
}
async function mailAbout(event: string): Promise<Mail | undefined> {
  const [, got] = await jmap([
    ["Email/query", { sort: [{ property: "receivedAt", isAscending: false }], limit: 25 }],
    ["Email/get", { "#ids": { resultOf: "0", name: "Email/query", path: "/ids" }, properties: ["id", "subject", "messageId", "from", "bodyValues", "textBody"], fetchTextBodyValues: true }],
  ])
  return (got!.list as Mail[]).find((mail) => Object.values(mail.bodyValues).some((part) => part.value.includes(`Event ID: ${event}`)))
}

beforeAll(async () => {
  prepare()
  recreateDatabase(database)
  apple = createSecureServer({ key: readFileSync(file("apple.key")), cert: readFileSync(file("apple.pem")) }, (request, response) => {
    let text = ""
    request.setEncoding("utf8")
    request.on("data", (chunk: string) => { text += chunk })
    request.on("end", async () => {
      const token = request.url.split("/").at(-1)!
      const host = String(request.headers[":authority"])
      pushes.push({ host, path: request.url, headers: request.headers as Record<string, string>, body: JSON.parse(text) })
      if (token.startsWith("slow")) await Bun.sleep(2_000)
      const refusal = answers[token.split("-")[0]!]?.(host)
      response.writeHead(refusal?.status ?? 200, { "apns-id": "test" })
      response.end(refusal ? JSON.stringify({ reason: refusal.reason }) : "")
    })
  })
  await new Promise<void>((ready) => apple.listen(0, "127.0.0.1", ready))
}, 60_000)
afterAll(async () => {
  await Promise.all(workers.map((worker) => worker.stop()))
  for (const worker of workers) worker.keepLog()
  await sql.close()
  apple?.close()
  rmSync(dir, { recursive: true, force: true })
})

let worker: ReturnType<typeof launch>

test("it waits for the release's migrations, then reports its health", async () => {
  worker = launch(0)
  await Bun.sleep(1_000)
  expect(worker.child.exitCode).toBeNull()
  expect(await worker.healthy()).toBe(false)
  run([backendBinary(kind), "migrate"], { quiet: true, env: { PATH: process.env.PATH ?? "", ...backendEnv({ port, database }) } })
  await until("health", worker.healthy)
  const health = await fetch(`${worker.url}/health`, { method: "POST" })
  expect(health.status).toBe(200)
  expect(await health.json()).toEqual({ status: "healthy", timestamp: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/), service: "notifications", push: true, email: true })
  await until("the first pass", async () => "lastProcessedAt" in await fetch(`${worker.url}/status`).then((r) => r.json()))
  expect(await fetch(`${worker.url}/status`).then((r) => r.json())).toEqual({ isRunning: true, pendingNotifications: 0, processedCount: 0, failedCount: 0, errors: [], lastProcessedAt: expect.any(String) })
  expect((await fetch(`${worker.url}/other`)).status).toBe(404)
}, 60_000)

test("a due reminder is pushed once to each calendar app, sealed and signed", async () => {
  await addUser("ada", "ada@example.invalid")
  await sql`INSERT INTO user_settings(id, user_id, "emailNotifications", updated_at) VALUES ('ada', 'ada', false, now())`
  await addDevice("ada", "phone")
  await addDevice("ada", "moved-tablet")
  await addDevice("ada", "mail-app", "onl.solace.mail")
  await addReminder("ada", "event-ada")
  await until("the push", async () => (await jobsOf("ada"))[0]?.status === "sent")
  // Another pass or two must not send it again.
  await Bun.sleep(6_000)
  expect((await jobsOf("ada")).map(({ channel, status, attempts }) => ({ channel, status, attempts }))).toEqual([{ channel: "push", status: "sent", attempts: 1 }])
  expect(pushesTo("phone")).toHaveLength(1)
  expect(pushesTo("moved-tablet").map((push) => push.host)).toEqual(APPLE)
  expect(pushesTo("mail-app")).toHaveLength(0)
  const push = pushesTo("phone")[0]!
  const [{ due }] = await sql`SELECT floor(extract(epoch FROM notification_time))::int AS due FROM event_notification WHERE id = 'reminder-event-ada'`
  expect(push.body).toEqual({
    aps: { alert: { title: "Event reminder", body: "You have an upcoming event" }, sound: "default", "mutable-content": 1, "thread-id": "event:event-ada" },
    type: "event_reminder", body: { t: "event", eid: "event-ada" }, eventId: "event-ada", enc: "v1.sealed.title", encl: "v1.sealed.lead", due,
  })
  expect(push.headers).toMatchObject({ ":method": "POST", "apns-topic": "onl.solace.calendar", "apns-push-type": "alert", "apns-priority": "10", "apns-collapse-id": "event:event-ada" })
  const [header, claims, signature] = push.headers.authorization!.replace(/^bearer /, "").split(".") as [string, string, string]
  expect(JSON.parse(atob(header))).toEqual({ alg: "ES256", kid: "KEY1234567" })
  expect(JSON.parse(atob(claims))).toEqual({ iss: "TEAM123456", iat: expect.any(Number) })
  const key = createPublicKey(readFileSync(file("push.p8")))
  expect(verify("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))).toBe(true)
  expect(await sql`SELECT token, environment FROM push_device WHERE user_id = 'ada' ORDER BY token`).toEqual([
    { token: "mail-app", environment: "production" }, { token: "moved-tablet", environment: "sandbox" }, { token: "phone", environment: "production" },
  ])
  expect(await sql`SELECT event_id, notification_type, minutes_before, status FROM notification_log WHERE user_id = 'ada'`).toEqual([{ event_id: "event-ada", notification_type: "push", minutes_before: 15, status: "sent" }])
}, 60_000)

test("new mail is pushed to the mail app for a day", async () => {
  await sql`INSERT INTO notification_job(id, user_id, kind, channel, payload, updated_at) VALUES ('mail-job', 'ada', 'new_mail', 'push', '{"kind":"new_mail","emailId":"m1","accountId":"a1","inboundCount":2}', now())`
  await until("the push", () => pushesTo("mail-app").length > 0)
  const push = pushesTo("mail-app")[0]!
  const [{ created }] = await sql`SELECT floor(extract(epoch FROM created_at))::int AS created FROM notification_job WHERE id = 'mail-job'`
  expect(push.body).toEqual({
    aps: { alert: { title: "New mail", body: "2 new messages" }, sound: "default", "mutable-content": 1, "thread-id": "mail:m1" },
    type: "new_mail", body: { t: "mail", mid: "m1" }, notificationJobId: "mail-job", emailId: "m1", accountId: "a1",
  })
  expect(push.headers).toMatchObject({ "apns-topic": "onl.solace.mail", "apns-collapse-id": "mail:m1", "apns-expiration": String(created + 86_400) })
}, 30_000)

test("a reminder no device takes is mailed instead", async () => {
  const event = `event-${crypto.randomUUID()}`
  await addUser("bo", "noreply@solace.test", true)
  await addDevice("bo", "gone-phone")
  await addReminder("bo", event)
  await until("the refusal", async () => (await jobsOf("bo"))[0]?.last_error !== undefined && (await jobsOf("bo"))[0]?.last_error !== null)
  const [refused] = await jobsOf("bo")
  expect(refused).toMatchObject({ channel: "push", status: "pending", attempts: 1, last_error: "APNs rejected an unregistered token" })
  expect(refused!.wait).toBeGreaterThan(5)
  expect(refused!.wait).toBeLessThanOrEqual(15)
  expect(await count(sql`SELECT count(*) AS n FROM push_device WHERE user_id = 'bo'`)).toBe(0)
  // The retries wait 15 and 30 seconds; the test does not.
  const hurry = async () => { await sql`UPDATE notification_job SET available_at = now() WHERE user_id = 'bo' AND status = 'pending' AND claimed_at IS NULL` }
  await until("the mail", async () => { await hurry(); return (await jobsOf("bo")).some((job) => job.channel === "email" && job.status === "sent") }, 40)
  expect((await jobsOf("bo")).map(({ channel, status, attempts }) => ({ channel, status, attempts }))).toEqual([{ channel: "push", status: "skipped", attempts: 3 }, { channel: "email", status: "sent", attempts: 1 }])
  expect(pushesTo("gone-phone")).toHaveLength(1)
  let mail: Mail | undefined
  await until("delivery", async () => (mail = await mailAbout(event)) !== undefined)
  expect(mail!.subject).toBe("Event reminder")
  expect(mail!.messageId[0]).toMatch(/^solace-reminder\.[0-9a-f]{32}@solace\.test$/)
  expect(mail!.from).toEqual([{ email: "noreply@solace.test", name: "Solace Test" }])
  expect(Object.values(mail!.bodyValues)[0]!.value.replaceAll("\r\n", "\n")).toStartWith("Your event starts in 15 minutes\n\nYou have an event at ")
  await jmap([["Email/set", { destroy: [mail!.id] }]])
}, 90_000)

test("the hourly cleanup deletes what the rules name and nothing else", async () => {
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000)
  await addUser("cy", "cy@example.invalid")
  for (const [id, days] of [["old", 2], ["new", 0]] as const) {
    await sql`INSERT INTO verification(id, identifier, value, expires_at, created_at, updated_at) VALUES (${id}, ${id}, 'x', ${ago(days)}, now(), now())`
  }
  for (const [id, status, days] of [["sent-old", "sent", 8], ["sent-new", "sent", 6], ["dead-old", "skipped", 31], ["dead-new", "skipped", 29]] as const) {
    await sql`INSERT INTO notification_job(id, user_id, kind, channel, payload, status, updated_at) VALUES (${id}, 'cy', 'new_mail', 'push', '{}', ${status}, ${ago(days)})`
  }
  for (const [id, days] of [["log-old", 31], ["log-new", 29]] as const) {
    await sql`INSERT INTO notification_log(id, event_id, user_id, notification_type, minutes_before, sent_at, status, created_at) VALUES (${id}, 'e', 'cy', 'push', 5, now(), 'sent', ${ago(days)})`
    await sql`INSERT INTO event_trash(id, user_id, event_id, calendar_id, rows, trashed_at) VALUES (${id}, 'cy', 'e', 'c', '{}', ${ago(days)})`
  }
  const kept = async (table: string) => (await sql`SELECT id FROM ${sql(table)} WHERE id IN ('old', 'new', 'sent-old', 'sent-new', 'dead-old', 'dead-new', 'log-old', 'log-new') ORDER BY id`).map((row: { id: string }) => row.id)
  // A second process whose clock reads eight seconds before 17 minutes past the hour.
  const second = Math.floor(Date.now() / 1000)
  const cleaner = launch(1, (((17 * 60 - 8 - second) % 3600) + 3600) % 3600)
  await until("health", cleaner.healthy)
  expect(await kept("verification")).toEqual(["new", "old"])
  await until("the cleanup", () => cleaner.log().includes("Retention cleanup complete"), 30)
  expect(await kept("verification")).toEqual(["new"])
  expect(await kept("notification_job")).toEqual(["dead-new", "sent-new"])
  expect(await kept("notification_log")).toEqual(["log-new"])
  expect(await kept("event_trash")).toEqual(["log-new"])
  expect(await cleaner.stop()).toBe(0)
}, 90_000)

test("SIGTERM lets a running push finish and ends the process", async () => {
  await addUser("di", "di@example.invalid")
  await addDevice("di", "slow-phone")
  await sql`INSERT INTO notification_job(id, user_id, kind, channel, payload, updated_at) VALUES ('slow-job', 'di', 'event_reminder', 'push', '{"kind":"event_reminder","eventId":"manual-test"}', now())`
  await until("the push", () => pushesTo("slow-phone").length > 0)
  const asked = Date.now()
  expect(await worker.stop()).toBe(0)
  expect(Date.now() - asked).toBeLessThan(8_000)
  expect((await jobsOf("di"))[0]).toMatchObject({ status: "sent", attempts: 1 })
  expect(worker.log()).toContain("Notification worker stopped")
  for (const secret of ["@", "phone", "sealed", STALWART.noreply, "BEGIN"]) expect(worker.log()).not.toContain(secret)
}, 30_000)
