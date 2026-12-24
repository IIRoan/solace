// Puts both backends through trouble around them: a slow, stalled or lost database, a mail server that never answers, idle and leaving clients, overload, a stop under load and little memory.
// usage: faults.ts [--backend rust,blood-release] [--only slow,stall,…] [--json file]; each server gets two cores and 1 GB, and they take turns. A run adds to what the file already holds.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { connect } from "node:net"
import { parseArgs } from "node:util"
import type { Socket } from "bun"
import { PG, databaseUrl, psql } from "./lib"
import { type Sent, account, at, calm, clients, oha, openServer, round, spread, statuses } from "./under-load"

const { values } = parseArgs({ options: { backend: { type: "string", default: "rust,blood-release" }, only: { type: "string", default: "" }, json: { type: "string" } } })
const wanted = (name: string) => {
  const chosen = values.only === "" || values.only.split(",").includes(name)
  if (chosen) calm()
  return chosen
}
const firstPort = Number(process.env.SOLACE_FAULTS_PORT ?? 16200)
/** The servers take turns on the same two; a second run beside this one needs others. */
const cores = process.env.SOLACE_FAULTS_CORES ?? "0-1"

interface Pipe { waiting: { at: number; data: Uint8Array }[]; timer?: Timer; other?: Socket<Pipe>; open: boolean }
/** PostgreSQL's port with a delay in each direction, and a switch that holds back or cuts everything. */
function middleman(port: number) {
  const control = { delayMs: 0, stalled: false, down: false }
  const sockets = new Set<Socket<Pipe>>()
  const flush = (to: Socket<Pipe>, pipe: Pipe) => {
    pipe.timer = undefined
    while (pipe.waiting[0] && !control.stalled && pipe.waiting[0].at <= performance.now()) {
      const { data } = pipe.waiting[0]
      const written = to.write(data)
      if (written < data.length) {
        pipe.waiting[0] = { at: 0, data: data.subarray(Math.max(written, 0)) }
        break
      }
      pipe.waiting.shift()
    }
    if (pipe.waiting[0]) pipe.timer = setTimeout(() => flush(to, pipe), control.stalled ? 20 : Math.max(pipe.waiting[0].at - performance.now(), 1))
  }
  const pass = (socket: Socket<Pipe>, data: Uint8Array) => {
    const { other } = socket.data
    if (!other) return
    const pipe = other.data
    pipe.waiting.push({ at: performance.now() + control.delayMs, data: Uint8Array.from(data) })
    if (!pipe.timer) flush(other, pipe)
  }
  const gone = (socket: Socket<Pipe>) => {
    clearTimeout(socket.data.timer)
    sockets.delete(socket)
    socket.data.other?.end()
  }
  const fresh = (): Pipe => ({ waiting: [], open: true })
  const server = Bun.listen<Pipe>({
    hostname: "127.0.0.1",
    port,
    socket: {
      async open(client) {
        client.data = fresh()
        if (control.down) return void client.terminate()
        sockets.add(client)
        client.pause()
        const upstream = await Bun.connect<Pipe>({ hostname: "127.0.0.1", port: PG.port, socket: { open: (s) => void (s.data = fresh()), data: pass, close: gone, drain: (s) => flush(s, s.data) } })
        sockets.add(upstream)
        upstream.data.other = client
        client.data.other = upstream
        client.resume()
      },
      data: pass,
      close: gone,
      drain: (s) => flush(s, s.data),
    },
  })
  return { control, cut: () => sockets.forEach((s) => s.terminate()), stop: () => server.stop(true) }
}

/** A mail server that takes requests and never answers them. */
const silent = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: () => new Promise<Response>(() => undefined) })

async function open(kind: string, port: number, options: { memory?: string; proxied?: boolean; database?: string } = {}) {
  const proxy = options.proxied ? middleman(port + 50) : undefined
  const env = (database: string) => ({ STALWART_BASE_URL: `http://127.0.0.1:${silent.port}`, ...(proxy ? { DATABASE_URL: databaseUrl(database).replace(`:${PG.port}/`, `:${port + 50}/`) } : {}) })
  return { ...(await openServer(kind, port, { ...options, cores, env })), proxy }
}

/** A request that needs nothing but the server itself. */
const BYSTANDER = "/api/account/signup-config"
/** Two clients for the bystander and one that probes as the platform would. */
function beside(url: string) {
  const [near, probe] = [clients(2, url + BYSTANDER, {}, 10), clients(1, `${url}/api/health`, {}, 20)]
  return { stop: async () => ({ near: await near.stop(), probe: await probe.stop() }) }
}
/** Seconds until a request that needs only the server is answered again. */
async function recovery(url: string) {
  const from = performance.now()
  while (!(await fetch(url + BYSTANDER, { signal: AbortSignal.timeout(120_000) }).then((r) => r.ok, () => false))) await Bun.sleep(20)
  return round((performance.now() - from) / 1000, 2)
}
const report: Record<string, Record<string, unknown>> = {}
const note = (experiment: string, kind: string, result: unknown) => {
  const side = kind === "rust" ? "rust" : "blood"
  report[experiment] = { ...report[experiment], [side]: result }
  console.log(`${experiment} · ${side}: ${JSON.stringify(result)}`)
}

for (const kind of values.backend.split(",")) {
  const port = firstPort + (kind === "rust" ? 0 : 1)
  const side = await open(kind, port, { proxied: true })
  const { url } = side.server
  const { headers, userId, calendarId } = await account(side)
  const { control, cut } = side.proxy as NonNullable<typeof side.proxy>

  if (wanted("trips")) {
    control.delayMs = 10
    const asked: [string, string, RequestInit][] = [["session", "/api/auth/get-session", {}], ["calendars", "/api/calendars", {}], ["settings", "/api/settings", {}], ["categories", "/api/categories", {}], ["events of a month", "/api/events?start=2026-06-01T00:00:00.000Z&end=2026-06-30T00:00:00.000Z", {}], ["new category", "/api/categories", { method: "POST", body: JSON.stringify({ color: "blue", encryptedName: "sealed", encryptionKeyVersion: 1 }) }], ["trash", "/api/events/trash", {}]]
    const trips: Record<string, number> = {}
    for (const [name, path, init] of asked) {
      const times: number[] = []
      for (let i = 0; i < 12; i++) {
        const from = performance.now()
        await fetch(url + path, { ...init, headers: { ...headers, "content-type": "application/json" } }).then((r) => r.arrayBuffer())
        times.push(performance.now() - from)
      }
      trips[name] = Math.round(at(times.sort((a, b) => a - b), 0.25) / 20.5)
    }
    control.delayMs = 0
    note("round trips to the database", kind, trips)
  }

  for (const delayMs of [0, 2, 10]) {
    if (!wanted("slow")) break
    control.delayMs = delayMs
    await Bun.sleep(300)
    const others = beside(url)
    const seen = await oha(`${url}/api/calendars`, 128, 3, headers)
    const { near, probe } = await others.stop()
    note(`database ${delayMs * 2} ms away, 128 clients`, kind, { ...seen, bystander: spread(near), healthProbe: spread(probe) })
  }
  control.delayMs = 0

  for (const [name, down] of [["stall", false], ["lost", true]] as const) {
    if (!wanted(name)) continue
    const busy = clients(64, `${url}/api/calendars`, { headers })
    const others = beside(url)
    await Bun.sleep(1000)
    const from = performance.now()
    if (down) {
      control.down = true
      cut()
    } else control.stalled = true
    await Bun.sleep(4000)
    control.down = control.stalled = false
    const back = performance.now()
    await Bun.sleep(3000)
    const [sent, { near, probe }] = [await busy.stop(), await others.stop()]
    const good = sent.filter((s) => s.status === 200 && s.from + s.ms > back).sort((a, b) => a.from + a.ms - (b.from + b.ms))[0]
    const lastBad = sent.filter((s) => s.status !== 200).map((s) => s.from + s.ms).sort((a, b) => b - a)[0]
    note(down ? "database gone for 4 s, 64 clients" : "database silent for 4 s, 64 clients", kind, { duringIt: statuses(sent.filter((s) => s.from + s.ms > from && s.from + s.ms < back)), firstGoodAnswerAfterMs: good ? Math.round(good.from + good.ms - back) : null, lastFailureAfterMs: lastBad && lastBad > back ? Math.round(lastBad - back) : 0, bystander: spread(near.filter((s) => s.from > from && s.from < back)), healthProbe: spread(probe.filter((s) => s.from > from && s.from < back)) })
  }

  if (wanted("mail")) {
    const gone = new AbortController()
    const waiting = Array.from({ length: 200 }, () => fetch(`${url}/api/mail/jmap/jmap/session`, { headers: { authorization: "Bearer synthetic" }, signal: gone.signal }).then((r) => r.status, () => 0))
    await Bun.sleep(500)
    const [others, reading] = [beside(url), clients(8, `${url}/api/calendars`, { headers })]
    await Bun.sleep(3000)
    const { near, probe } = await others.stop()
    const result = { bystander: spread(near), healthProbe: spread(probe), calendars: spread(await reading.stop()), memoryMb: side.memory() }
    gone.abort()
    await Promise.all(waiting)
    note("200 relayed requests to a silent mail server", kind, { ...result, secondsUntilOthersAreServedOnceTheyLeave: await recovery(url) })
  }

  if (wanted("leave")) {
    psql(side.database, `INSERT INTO calendar_event(id, title, start, "end", user_id, calendar_id, encrypted_content, encryption_state, encryption_key_version, updated_at)
      SELECT 'leave-' || g, '', '2026-03-01'::timestamp + g * interval '3 hours', '2026-03-01'::timestamp + g * interval '4 hours', '${userId}', '${calendarId}', repeat('A', 420), 'encrypted', 2, now() FROM generate_series(1, 200) g`)
    let [busy, left] = [true, 0]
    const leaving = Promise.all(Array.from({ length: 48 }, async () => {
      while (busy) await fetch(`${url}/api/events?start=2026-03-01T00:00:00.000Z&end=2026-03-31T00:00:00.000Z`, { headers, signal: AbortSignal.timeout(Math.ceil(Math.random() * 100)) }).then((r) => r.arrayBuffer()).catch(() => left++)
    }))
    const writers = clients(4, `${url}/api/categories`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ color: "blue", encryptedName: "sealed", encryptionKeyVersion: 1 }) }, 5)
    await Bun.sleep(5000)
    const sent = await writers.stop()
    busy = false
    await leaving
    note("48 clients that keep hanging up on listings", kind, { hungUp: left, writesOfOthersPerSecond: Math.round(sent.filter((s) => s.status === 200).length / 5), ...spread(sent), secondsUntilOthersAreServedOnceTheyLeave: await recovery(url) })
    await Bun.sleep(1000)
  }

  if (wanted("idle")) {
    const before = side.memory()
    const sockets = await Promise.all(Array.from({ length: 4000 }, () => new Promise<ReturnType<typeof connect> | undefined>((done) => {
      const socket = connect(port, "127.0.0.1", () => (socket.write(`GET ${BYSTANDER} HTTP/1.1\r\nhost: localhost\r\n\r\n`), done(socket)))
      socket.on("error", () => done(undefined))
      socket.on("data", () => undefined)
    })))
    await Bun.sleep(1500)
    const kept = sockets.filter((s) => s && !s.destroyed && s.readyState === "open").length
    const beside = clients(4, `${url}/api/calendars`, { headers }, 5)
    await Bun.sleep(1500)
    note("4,000 idle connections", kind, { open: kept, memoryMb: [before, side.memory()], calendars: spread(await beside.stop()), statuses: statuses(beside.sent) })
    for (const socket of sockets) socket?.destroy()
    await Bun.sleep(300)
  }

  if (wanted("reader")) {
    psql(side.database, `INSERT INTO calendar_event(id, title, start, "end", user_id, calendar_id, encrypted_content, encryption_state, encryption_key_version, updated_at)
      SELECT 'reader-' || g, '', '2030-01-01'::timestamp + g * interval '50 minutes', '2030-01-01'::timestamp + g * interval '60 minutes', '${userId}', '${calendarId}', repeat('A', 420), 'encrypted', 2, now() FROM generate_series(1, 9000) g`)
    const from = performance.now()
    const path = "/api/events?start=2030-01-01T00:00:00.000Z&end=2030-12-30T00:00:00.000Z"
    const [got, whole] = await new Promise<[number, number]>((done) => {
      let [bytes, length] = [0, Number.POSITIVE_INFINITY]
      const socket = connect(port, "127.0.0.1", () => socket.write(`GET ${path} HTTP/1.1\r\nhost: localhost\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`))
      socket.on("data", (chunk) => {
        if (bytes === 0) length = Number(/content-length: (\d+)/i.exec(chunk.toString("latin1"))?.[1]) + chunk.indexOf("\r\n\r\n") + 4
        bytes += chunk.length
        if (bytes >= length) return void (done([bytes, length]), socket.destroy())
        socket.pause()
        setTimeout(() => socket.resume(), chunk.length / 400)
      })
      socket.on("error", () => done([bytes, length]))
      socket.on("close", () => done([bytes, length]))
    })
    note("16 MB read at 400 KB/s", kind, { readMb: round(got / 1e6), ofMb: round(whole / 1e6), seconds: round((performance.now() - from) / 1000) })
  }

  if (wanted("reuse")) {
    const socket = connect(port, "127.0.0.1")
    const ask = () => new Promise<string>((done) => {
      socket.once("data", (chunk) => done(chunk.toString("latin1").slice(9, 12)))
      socket.once("close", () => done("closed"))
      socket.write("GET /api/health HTTP/1.1\r\nhost: localhost\r\n\r\n")
    })
    socket.on("error", () => undefined)
    const answers = [await ask()]
    await Bun.sleep(75_000)
    answers.push(socket.destroyed || socket.readyState !== "open" ? "closed" : await ask())
    note("a connection used again after 75 s", kind, answers)
    socket.destroy()
  }

  await side.server.stop()
  side.proxy?.stop()

  if (wanted("overload")) {
    const direct = await open(kind, port, { database: side.database })
    for (const connections of [256, 1024, 4000]) {
      calm()
      note(`overload, ${connections} clients`, kind, { ...(await oha(`${url}/api/calendars`, connections, 4, headers)), memoryMb: direct.memory() })
    }
    await direct.server.stop()
  }

  if (wanted("stop")) {
    const [codes, took, pending]: [number[], number[], Sent[]] = [[], [], []]
    for (let i = 0; i < 6; i++) {
      const direct = await open(kind, port, { database: side.database })
      const busy = clients(64, `${url}${i % 2 ? "/api/calendars" : "/api/events?start=2026-06-01T00:00:00.000Z&end=2026-06-30T00:00:00.000Z"}`, { headers })
      await Bun.sleep(700)
      const from = performance.now()
      process.kill(direct.pid, "SIGTERM")
      codes.push(await direct.server.stop())
      took.push(performance.now() - from)
      pending.push(...(await busy.stop()).filter((s) => s.from < from && s.from + s.ms > from).map((s) => ({ ...s, from: from - s.from })))
    }
    const cut = pending.filter((s) => s.status === 0)
    note("six stops with 64 clients each", kind, { exitCodes: [...new Set(codes)], slowestExitMs: Math.round(Math.max(...took)), underWay: pending.length, answered: pending.filter((s) => s.status === 200).length, cutOff: cut.length, longestUnderWayOfThoseMs: round(Math.max(0, ...cut.map((s) => s.from))) })
  }

  if (wanted("memory")) {
    const found: Record<string, unknown> = {}
    for (const memory of ["8M", "12M", "16M", "24M", "32M", "64M", "128M"]) {
      const small = await open(kind, port, { memory, database: side.database }).catch(() => undefined)
      if (!small) {
        found[memory] = "does not start"
        continue
      }
      const seen = await oha(`${small.server.url}/api/calendars`, 64, 3, headers)
      const alive = await fetch(`${small.server.url}/api/health`).then((r) => r.ok, () => false)
      found[memory] = alive ? { rps: seen.rps, p99: seen.p99, errors: seen.errors } : "killed under load"
      await small.server.stop()
    }
    note("the least memory, 64 clients", kind, found)
  }
}
await silent.stop(true)
if (values.json) {
  const earlier: { experiments?: typeof report } = existsSync(values.json) ? JSON.parse(readFileSync(values.json, "utf8")) : {}
  const experiments = { ...earlier.experiments }
  for (const [name, sides] of Object.entries(report)) experiments[name] = { ...experiments[name], ...sides }
  writeFileSync(values.json, `${JSON.stringify({ date: new Date().toISOString(), experiments }, null, 1)}\n`)
}
