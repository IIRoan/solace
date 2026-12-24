// What each successful request of the parity scenarios costs on either side: time for one client, SQL statements and time inside PostgreSQL.
// usage: costs.ts [--backend blood-release] [--repeats 2] [--json generated/results/costs.json]
import { writeFileSync } from "node:fs"
import { parseArgs } from "node:util"
import { World } from "../tests/parity/harness"
import { operationOf } from "../tests/parity/probes"
import { scenarios } from "../tests/parity/scenarios"
import { SQL } from "bun"
import { databaseUrl, psql, recreateDatabase, startBackend } from "./lib"

const { values } = parseArgs({ options: { backend: { type: "string", default: "blood-release" }, repeats: { type: "string", default: "2" }, json: { type: "string" } } })
const port = Number(process.env.SOLACE_PARITY_PORT ?? 16120)
psql("postgres", "CREATE EXTENSION IF NOT EXISTS pg_stat_statements")
/** Its own connection to another database, so that asking is not counted. */
const statistics = new SQL(databaseUrl("postgres"), { max: 1 })

interface Cost { ms: number; statements: number; databaseMs: number }
type Costs = Map<string, Cost[]>
async function open(backend: string, at: number) {
  const database = `solace_test_blood_costs_${at}`
  recreateDatabase(database)
  psql("postgres", `ALTER DATABASE ${database} SET synchronous_commit = off`)
  const server = await startBackend(backend, { port: at, database, log: `costs-${backend}.log` })
  const oid = Number(psql("postgres", `SELECT oid FROM pg_database WHERE datname = '${database}'`))
  const spent = async () => {
    const [row] = (await statistics`SELECT coalesce(sum(calls), 0)::int AS calls, coalesce(sum(total_exec_time + total_plan_time), 0)::float8 AS ms FROM pg_stat_statements WHERE dbid = ${oid}`) as { calls: number; ms: number }[]
    return row ?? { calls: 0, ms: 0 }
  }
  return { backend, database, server, spent, costs: new Map() as Costs }
}
type Side = Awaited<ReturnType<typeof open>>

// Refusals say nothing about the work an operation does, and a stream's time is how long it stays open.
const chosen = scenarios.filter((s) => !s.name.startsWith("validation-") && s.name !== "guests" && !["mail-realtime", "relay"].includes(s.name))

async function play(side: Side, scenario: (typeof scenarios)[number], counted: boolean) {
  const world = new World(side.server.url, side.database, scenario.name, new Date())
  const seen: Cost[] = []
  world.around = async (exchange) => {
    const before = await side.spent()
    const from = performance.now()
    const answer = await exchange()
    const ms = performance.now() - from
    const after = await side.spent()
    seen.push({ ms, statements: after.calls - before.calls, databaseMs: after.ms - before.ms })
    return answer
  }
  await world.clear()
  await scenario.run(world)
  await world.close()
  if (!counted) return
  let at = 0
  for (const exchange of world.exchanges) {
    if (exchange.route.startsWith("MAIL ")) continue
    const cost = seen[at++]
    if (!cost || exchange.status >= 400) continue
    const operation = operationOf(exchange.route)
    side.costs.set(operation, [...(side.costs.get(operation) ?? []), cost])
  }
}

const sides = [await open("rust", port), await open(values.backend, port + 1)] as const
const started = performance.now()
// The first pass warms both up, side by side; the counted ones alternate.
await Promise.all(sides.map(async (side) => { for (const scenario of chosen) await play(side, scenario, false) }))
for (let repeat = 0; repeat < Number(values.repeats); repeat++) for (const scenario of chosen) for (const side of sides) await play(side, scenario, true)
await Promise.all(sides.map((side) => side.server.stop()))
await statistics.end()

const middle = (items: number[]) => [...items].sort((a, b) => a - b)[Math.floor(items.length / 2)] ?? 0
const summary = (costs: Cost[] = []) => ({ requests: costs.length, ms: Number(middle(costs.map((c) => c.ms)).toFixed(2)), statements: middle(costs.map((c) => c.statements)), databaseMs: Number(middle(costs.map((c) => c.databaseMs)).toFixed(2)) })
const operations = [...sides[0].costs.keys()].filter((name) => sides[1].costs.has(name)).sort().map((operation) => ({ operation, rust: summary(sides[0].costs.get(operation)), blood: summary(sides[1].costs.get(operation)) }))
if (values.json) writeFileSync(values.json, `${JSON.stringify({ date: new Date().toISOString(), repeats: Number(values.repeats), seconds: Math.round((performance.now() - started) / 1000), operations }, null, 1)}\n`)
for (const { operation, rust, blood } of operations) console.log(`${operation.padEnd(36)} ms ${String(rust.ms).padStart(7)} / ${String(blood.ms).padStart(7)}   statements ${String(rust.statements).padStart(3)} / ${String(blood.statements).padStart(3)}   in PostgreSQL ${String(rust.databaseMs).padStart(6)} / ${String(blood.databaseMs).padStart(6)} ms`)
console.log(`costs: ${operations.length} operations, Blood faster in ${operations.filter((o) => o.blood.ms < o.rust.ms).length}, fewer statements in ${operations.filter((o) => o.blood.statements < o.rust.statements).length}, more in ${operations.filter((o) => o.blood.statements > o.rust.statements).length} (Rust / Blood)`)
