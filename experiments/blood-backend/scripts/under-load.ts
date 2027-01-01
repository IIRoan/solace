// What the measuring scripts share: clients that keep asking, a load generator with a fixed plan, and a server in a cgroup of its own.
import { readFileSync } from "node:fs"
import { basename, join } from "node:path"
import { World } from "../tests/parity/harness"
import { event, planner } from "../tests/parity/scenarios/calendars"
import { LOCAL, backendBinary, backendEnv, psql, recreateDatabase, run, startBackend } from "./lib"

const OHA = join(LOCAL, "tools/bin/oha")

/** Waits, at most half a minute, for a second in which four fifths of the machine are idle, so that somebody else's build does not end up in a measurement. */
export function calm() {
  const read = () => {
    const spent = (readFileSync("/proc/stat", "utf8").split("\n")[0] ?? "").split(/\s+/).slice(1, 9).map(Number)
    return { idle: (spent[3] ?? 0) + (spent[4] ?? 0), all: spent.reduce((sum, n) => sum + n, 0) }
  }
  for (let i = 0; i < 30; i++) {
    const before = read()
    Bun.sleepSync(1000)
    const after = read()
    if ((after.idle - before.idle) / (after.all - before.all) >= 0.8) return
  }
}
export const round = (n: number, digits = 1) => Number(n.toFixed(digits))
export const at = (sorted: number[], share: number) => sorted[Math.min(Math.floor(sorted.length * share), sorted.length - 1)] ?? 0
export type Sent = { status: number; ms: number; from: number }
/** Clients that each send the next request as soon as the last is answered, until `stop`. */
export function clients(count: number, url: string, init: RequestInit = {}, pause = 0) {
  const sent: Sent[] = []
  let running = true
  const all = Promise.all(
    Array.from({ length: count }, async () => {
      while (running) {
        const from = performance.now()
        const status = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }).then(async (r) => (await r.arrayBuffer(), r.status), () => 0)
        sent.push({ status, ms: performance.now() - from, from })
        if (pause > 0 || status === 0) await Bun.sleep(pause || 20)
      }
    }),
  )
  return { sent, stop: async () => ((running = false), await all, sent) }
}
export const spread = (sent: Sent[]) => {
  const times = sent.map((s) => s.ms).sort((a, b) => a - b)
  return { requests: sent.length, p50: round(at(times, 0.5)), p99: round(at(times, 0.99)), max: round(times.at(-1) ?? 0) }
}
export const statuses = (sent: Sent[]) => Object.fromEntries([...Map.groupBy(sent, (s) => s.status || "failed")].map(([status, items]) => [status, items.length]))

/** `perSecond` sends at that rate whatever the answers do, and counts the wait of a request that could not be sent in time. */
export async function oha(url: string, connections: number, seconds: number, headers: Record<string, string>, perSecond = 0) {
  const command = ["taskset", "-c", "12-21", OHA, "--no-tui", "--output-format", "json", "-z", `${seconds}s`, "-c", String(connections), ...(perSecond > 0 ? ["-q", String(perSecond), "--latency-correction"] : []), ...Object.entries(headers).flatMap(([k, v]) => ["-H", `${k}: ${v}`]), url]
  const report = JSON.parse(await new Response(Bun.spawn(command, { stdout: "pipe" }).stdout).text())
  const errors = Object.entries(report.errorDistribution as Record<string, number>).filter(([reason]) => !/deadline/.test(reason)).reduce((sum, [, n]) => sum + n, 0)
  return { rps: Math.round(report.summary.requestsPerSec), p50: round((report.latencyPercentiles.p50 ?? 0) * 1000), p99: round((report.latencyPercentiles.p99 ?? 0) * 1000), statuses: report.statusCodeDistribution as Record<string, number>, errors }
}

/** One server in a cgroup of its own; `database` reuses one that is already filled. */
export async function openServer(kind: string, port: number, options: { cores: string; memory?: string; database?: string; env?: (database: string) => Record<string, string> }) {
  const database = options.database ?? `solace_test_blood_faults_${port}`
  if (!options.database) {
    recreateDatabase(database)
    psql("postgres", `ALTER DATABASE ${database} SET synchronous_commit = off`)
    run([backendBinary(kind), "migrate"], { env: backendEnv({ port, database }), quiet: true })
  }
  const unit = `solace-blood-faults-${process.pid}-${port}-${Math.random().toString(36).slice(2, 8)}.scope`
  const prefix = ["systemd-run", "--user", "--scope", "--quiet", "--collect", `--unit=${unit}`, "-p", `MemoryMax=${options.memory ?? "1G"}`, "-p", "MemorySwapMax=0", "-p", "CPUWeight=10000", "taskset", "-c", options.cores]
  const server = await startBackend(kind, { port, database, log: `faults-${basename(kind)}.log`, prefix, env: options.env?.(database) ?? {}, migrate: false })
  const pid = Number(run(["pgrep", "-n", "-f", `^${backendBinary(kind)} serve`], { quiet: true }).trim())
  const status = (field: string) => round(Number(new RegExp(`${field}:\\s+(\\d+)`).exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0) / 1024)
  return { kind, port, database, server, pid, memory: () => status("VmRSS"), peakMemory: () => status("VmHWM") }
}

const DONE = { cookie: "", origin: "http://localhost:4100", "x-solace-encryption-version": "2", "x-solace-account-key-version": "2" }
/** A planner with one calendar and twenty events, and the headers to ask as them; rate limits are counted but never reached. */
export async function account(side: { server: { url: string }; database: string }) {
  const world = new World(side.server.url, side.database, "faults", new Date("2026-03-01T00:00:00Z"))
  const { user, calendarId } = await planner(world)
  await world.sql.unsafe("CREATE FUNCTION unlimited() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.count := 1; RETURN NEW; END $$; CREATE TRIGGER unlimited BEFORE INSERT OR UPDATE ON rate_limit FOR EACH ROW EXECUTE FUNCTION unlimited()")
  for (let i = 0; i < 20; i++) await user.post("/api/events", { body: event(world, calendarId, `event ${i}`) })
  await world.close()
  return { calendarId, userId: user.userId, headers: { ...DONE, cookie: [...user.cookies].map(([name, value]) => `${name}=${value}`).join("; ") } }
}

