// Measures the release builds of both backends under equal limits, data and load, alternating between them.
// usage: benchmark.ts [--profile 2x1g] [--seconds 3] [--runs 5] [--only name,…] [--sustained seconds] ; results go to generated/benchmarks/<profile>.json
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { cpus, totalmem } from "node:os"
import { parseArgs } from "node:util"
import { World } from "../tests/parity/harness"
import { LOCAL, PG, ROOT, backendBinary, psql, recreateDatabase, run, startBackend } from "./lib"
import { calm } from "./under-load"

const { values } = parseArgs({
  options: {
    profile: { type: "string", default: "4x4g" },
    seconds: { type: "string", default: "3" },
    runs: { type: "string", default: "5" },
    only: { type: "string", default: "" },
    sustained: { type: "string", default: "0" },
  },
})
/** CPU quota and memory limit of the server's own cgroup; the load generator and PostgreSQL run on other cores. */
const PROFILES: Record<string, { cpus: number; memory: string }> = {
  "1x512m": { cpus: 1, memory: "512M" },
  "2x1g": { cpus: 2, memory: "1G" },
  "2x4g": { cpus: 2, memory: "4G" },
  "4x4g": { cpus: 4, memory: "4G" },
}
const profile = PROFILES[values.profile]
if (!profile) throw new Error(`unknown profile; use ${Object.keys(PROFILES).join(", ")}`)
const OHA = join(LOCAL, "tools/bin/oha")
if (!existsSync(OHA)) throw new Error("oha is not installed; run `just bench-tools`")

const cores = cpus().length
const [SERVER_CORES, LOAD_CORES] = [`0-${profile.cpus - 1}`, `${Math.floor(cores / 2)}-${cores - 1}`]
const [seconds, runs] = [Number(values.seconds), Number(values.runs)]

interface Load { name: string; method?: string; path: string; body?: unknown; connections: number }
interface Measure { rps: number; averageMs: number; p50: number; p95: number; p99: number; errors: number }
interface Result extends Measure { name: string; connections: number; spreadPercent: number; cpuMsPerRequest: number; memoryMb: number }

const from = "2026-03-01T00:00:00.000Z"
const loads = (ids: { calendar: string; category: string; event: string }): Load[] => [
  { name: "health", path: "/api/health", connections: 32 },
  { name: "plain JSON", path: "/api/account/signup-config", connections: 32 },
  { name: "one row (session)", path: "/api/auth/get-session", connections: 32 },
  { name: "several reads (categories)", path: "/api/categories", connections: 32 },
  { name: "calendar listing", path: "/api/calendars", connections: 32 },
  { name: "insert (category)", method: "POST", path: "/api/categories", body: { color: "blue", encryptedName: "sealed-name", encryptionKeyVersion: 1 }, connections: 16 },
  { name: "update (category)", method: "PUT", path: `/api/categories/${ids.category}`, body: { color: "rose" }, connections: 16 },
  // One client, because the API refuses the slower of two updates of the same event.
  {
    name: "transaction (event update)",
    method: "PUT",
    path: `/api/events/${ids.event}`,
    body: { start: "2026-06-05T10:00:00.000Z", end: "2026-06-05T11:00:00.000Z" },
    connections: 1,
  },
  { name: "event listing (200 events)", path: `/api/events?start=${from}&end=2026-03-31T00:00:00.000Z`, connections: 16 },
  { name: "recurrence (20 series, 90 days)", path: "/api/events?start=2026-04-01T00:00:00.000Z&end=2026-06-30T00:00:00.000Z", connections: 16 },
  { name: "large JSON (search corpus)", path: "/api/events/search-corpus?limit=200", connections: 8 },
  { name: "body validation (refused)", method: "POST", path: "/api/categories", body: { color: "nope", encryptedName: 3, extra: Array.from({ length: 50 }, (_, i) => ({ i })) }, connections: 32 },
  { name: "get-session, 1 connection", path: "/api/auth/get-session", connections: 1 },
  { name: "get-session, 256 connections", path: "/api/auth/get-session", connections: 256 },
]

/** The same rows on both sides; rate limits are counted but never reached. */
async function seed(url: string, database: string) {
  const world = new World(url, database, "benchmark", new Date("2026-03-01T00:00:00Z"))
  const user = await world.account("bench")
  await world.sql.unsafe(`CREATE FUNCTION bench_never_limited() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.count := 1; RETURN NEW; END $$;
    CREATE TRIGGER bench_never_limited BEFORE INSERT OR UPDATE ON rate_limit FOR EACH ROW EXECUTE FUNCTION bench_never_limited()`)
  const sealed = "A".repeat(420)
  await world.sql.unsafe(`
    INSERT INTO calendar(id, name, color, user_id, encrypted_name, encryption_state, is_default, updated_at) SELECT 'bench-cal-' || g, '', 'blue', '${user.userId}', 'sealed', 'encrypted', g = 1, now() FROM generate_series(1, 5) g;
    INSERT INTO event_category(id, name, color, user_id, encrypted_name, encryption_state, updated_at) SELECT 'bench-cat-' || g, '', 'blue', '${user.userId}', 'sealed', 'encrypted', now() FROM generate_series(1, 10) g;
    INSERT INTO calendar_event(id, title, start, "end", user_id, calendar_id, category_id, encrypted_content, encryption_state, encryption_key_version, updated_at)
      SELECT 'bench-event-' || g, '', '${from}'::timestamp + g * interval '3 hours', '${from}'::timestamp + g * interval '3 hours' + interval '1 hour', '${user.userId}', 'bench-cal-' || (1 + g % 5), 'bench-cat-' || (1 + g % 10), '${sealed}', 'encrypted', 2, now() FROM generate_series(1, 200) g;
    INSERT INTO calendar_event(id, title, start, "end", recurrence, timezone, user_id, calendar_id, encrypted_content, encryption_state, encryption_key_version, updated_at)
      SELECT 'bench-series-' || g, '', '2026-04-01T08:00:00'::timestamp + g * interval '10 minutes', '2026-04-01T08:30:00'::timestamp + g * interval '10 minutes', CASE WHEN g % 2 = 0 THEN '{"frequency":"weekly","interval":1,"byWeekDay":[1,3,5]}' ELSE '{"frequency":"daily","interval":2}' END, 'Europe/Amsterdam', '${user.userId}', 'bench-cal-1', '${sealed}', 'encrypted', 2, now() FROM generate_series(1, 20) g;
    ANALYZE;`)
  await world.close()
  return { cookie: [...user.cookies].map(([name, value]) => `${name}=${value}`).join("; "), ids: { calendar: "bench-cal-1", category: "bench-cat-1", event: "bench-event-1" } }
}

const unitValue = (unit: string, property: string) => Number(run(["systemctl", "--user", "show", unit, "-p", property, "--value"], { quiet: true }).trim())
const median = (numbers: number[]) => [...numbers].sort((a, b) => a - b)[Math.floor(numbers.length / 2)] ?? 0
const round = (value: number, digits = 2) => Number(value.toFixed(digits))

function attack(url: string, cookie: string, load: Load, duration: number): Measure {
  const out = run(
    [
      "taskset", "-c", LOAD_CORES, OHA, "--no-tui", "--output-format", "json", "-z", `${duration}s`, "-c", String(load.connections), "-m", load.method ?? "GET",
      "-H", `cookie: ${cookie}`, "-H", "origin: http://localhost:4100", "-H", "x-solace-encryption-version: 2", "-H", "x-solace-account-key-version: 2", ...(load.body ? ["-H", "content-type: application/json", "-d", JSON.stringify(load.body)] : []), `${url}${load.path}`,
    ],
    { quiet: true },
  )
  const report = JSON.parse(out)
  const expected = load.name.includes("refused") ? "400" : "200"
  const statuses = report.statusCodeDistribution as Record<string, number>
  const answered = Object.values(statuses).reduce((sum, count) => sum + count, 0)
  const failed = Object.entries(report.errorDistribution as Record<string, number>).filter(([reason]) => !/deadline/.test(reason)).reduce((sum, [, count]) => sum + count, 0)
  const ms = (value: number | null) => (value ?? 0) * 1000
  return { rps: report.summary.requestsPerSec, averageMs: ms(report.summary.average), p50: ms(report.latencyPercentiles.p50), p95: ms(report.latencyPercentiles.p95), p99: ms(report.latencyPercentiles.p99), errors: answered - (statuses[expected] ?? 0) + failed }
}

/** One backend in its own cgroup with its own seeded database, started and ready for load. */
async function open(backend: "rust" | "blood-release", port: number) {
  const database = `solace_test_blood_bench_${backend === "rust" ? "rust" : "blood"}`
  recreateDatabase(database)
  // Otherwise every write measures the disk, which other programs use too.
  psql("postgres", `ALTER DATABASE ${database} SET synchronous_commit = off`)
  const unit = `solace-blood-bench-${process.pid}-${backend === "rust" ? "rust" : "blood"}.scope`
  const prefix = ["systemd-run", "--user", "--scope", "--quiet", "--collect", `--unit=${unit}`, "-p", `MemoryMax=${profile?.memory}`, "-p", "MemorySwapMax=0", "-p", "CPUWeight=10000", "taskset", "-c", SERVER_CORES]
  const options = { port, database, log: `bench-${backend}.log`, prefix }
  const started = performance.now()
  let server = await startBackend(backend, options)
  const coldStartMs = performance.now() - started
  const { cookie, ids } = await seed(server.url, database)
  await server.stop()
  const starts: number[] = []
  for (let i = 0; i < 5; i++) {
    const at = performance.now()
    server = await startBackend(backend, { ...options, migrate: false })
    starts.push(performance.now() - at)
    if (i < 4) await server.stop()
  }
  await Bun.sleep(500)
  const pid = Number(run(["pgrep", "-n", "-f", `^${backendBinary(backend)} serve`], { quiet: true }).trim())
  const rss = () => round(Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0) / 1024, 1)
  return { backend, database, unit, server, cookie, rss, loads: loads(ids), idleMb: rss(), coldStartMs, startMs: median(starts), results: [] as Result[], sustained: [] as { second: number; memoryMb: number }[], sustainedErrors: 0 }
}
type Side = Awaited<ReturnType<typeof open>>

/** Alternates between the sides run by run, so what else this machine does falls on both. */
function measure(sides: Side[], name: string) {
  const rounds = sides.map((side) => {
    psql(side.database, "DELETE FROM event_category WHERE id NOT LIKE 'bench-%'")
    const load = side.loads.find((l) => l.name === name)
    if (!load) throw new Error(`no request is called ${name}`)
    attack(side.server.url, side.cookie, load, 1)
    return { side, load, cpuMs: 0, measures: [] as Measure[] }
  })
  for (let i = 0; i < runs; i++) {
    for (const round of rounds) {
      calm()
      const before = unitValue(round.side.unit, "CPUUsageNSec")
      round.measures.push(attack(round.side.server.url, round.side.cookie, round.load, seconds))
      round.cpuMs += (unitValue(round.side.unit, "CPUUsageNSec") - before) / 1e6
    }
  }
  for (const { side, load, cpuMs, measures } of rounds) {
    const rates = measures.map((r) => r.rps)
    const pick = (key: keyof Measure) => round(median(measures.map((r) => r[key])))
    const result: Result = {
      name, connections: load.connections, rps: Math.round(median(rates)), averageMs: pick("averageMs"), p50: pick("p50"), p95: pick("p95"), p99: pick("p99"),
      errors: measures.reduce((sum, r) => sum + r.errors, 0), spreadPercent: round(((Math.max(...rates) - Math.min(...rates)) / median(rates)) * 100, 1), cpuMsPerRequest: round(cpuMs / (rates.reduce((sum, rate) => sum + rate, 0) * seconds), 3), memoryMb: side.rss(),
    }
    side.results.push(result)
    console.log(`${side.backend} ${name}: ${result.rps} rps, p50 ${result.p50} ms, p99 ${result.p99} ms, ${result.cpuMsPerRequest} CPU ms, ${result.errors} errors, ${result.memoryMb} MB, spread ${result.spreadPercent}%`)
  }
}

/** A mix of requests for a long time, one side after the other, watching resident memory. */
function sustain(side: Side, duration: number) {
  const mixed = side.loads.filter((l) => /session\)|categories|calendar listing|update|event listing|recurrence/.test(l.name))
  const until = performance.now() + duration * 1000
  for (let i = 0; performance.now() < until; i++) {
    const load = mixed[i % mixed.length]
    if (load) side.sustainedErrors += attack(side.server.url, side.cookie, load, 5).errors
    side.sustained.push({ second: (i + 1) * 5, memoryMb: side.rss() })
  }
}

async function close(side: Side) {
  const peakCgroupMb = round(unitValue(side.unit, "MemoryPeak") / 1024 / 1024, 1)
  const exitCode = await side.server.stop()
  return {
    backend: side.backend, binaryMb: round(statSync(backendBinary(side.backend)).size / 1024 / 1024, 1), coldStartWithMigrationsMs: Math.round(side.coldStartMs), startMs: Math.round(side.startMs), idleMb: side.idleMb, afterLoadMb: side.results.at(-1)?.memoryMb ?? 0,
    peakCgroupMb, exitCode, results: side.results, sustained: side.sustained, sustainedErrors: side.sustainedErrors,
  }
}

const load = Number(readFileSync("/proc/loadavg", "utf8").split(" ")[0])
if (load > 4) console.warn(`the machine is busy (load ${load}); results will vary`)
const sides = [await open("rust", 16090), await open("blood-release", 16091)]
for (const { name } of sides[0]?.loads ?? []) if (values.only === "" || values.only.split(",").some((wanted) => name.startsWith(wanted))) measure(sides, name)
if (Number(values.sustained) > 0) for (const side of sides) sustain(side, Number(values.sustained))
const backends = [await close(sides[0] as Side), await close(sides[1] as Side)]
const report = {
  date: new Date().toISOString(), profile: values.profile, limits: profile, serverCores: SERVER_CORES, loadCores: LOAD_CORES, seconds, runs, loadBefore: load,
  machine: { cpu: cpus()[0]?.model, cores, memoryGb: Math.round(totalmem() / 2 ** 30), kernel: run(["uname", "-r"], { quiet: true }).trim(), postgres: run(["podman", "exec", PG.container, "postgres", "--version"], { quiet: true }).trim() },
  backends,
}
mkdirSync(join(ROOT, "generated/benchmarks"), { recursive: true })
writeFileSync(join(ROOT, `generated/benchmarks/${values.profile}${Number(values.sustained) > 0 ? "-sustained" : ""}.json`), `${JSON.stringify(report, null, 1)}\n`)
const [rust, blood] = report.backends
console.log(`\n${values.profile}: start ${rust?.startMs} / ${blood?.startMs} ms, idle ${rust?.idleMb} / ${blood?.idleMb} MB, peak ${rust?.peakCgroupMb} / ${blood?.peakCgroupMb} MB (Rust / Blood)`)
