// Runs the parity scenarios against the Rust reference and a Blood build, each on a database of its own, and compares answers, headers and stored rows.
// usage: parity.ts [--backend blood|blood-release] [--lanes 4] [--no-build] [--json file] [--verbose] [scenario …]
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { ACCEPTED, type Exchange, type Scenario, World, differences } from "../tests/parity/harness"
import { scenarios } from "../tests/parity/scenarios"
import { operationOf } from "../tests/parity/probes"
import { ARTIFACTS, recreateDatabase, run, startBackend } from "./lib"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { backend: { type: "string", default: "blood" }, lanes: { type: "string", default: "4" }, "no-build": { type: "boolean", default: false }, json: { type: "string" }, verbose: { type: "boolean", default: false } },
})
if (values.backend === "blood" && !values["no-build"]) run(["bun", "scripts/build.ts", "dev"], { quiet: true })
const firstPort = Number(process.env.SOLACE_PARITY_PORT ?? 16100)

/** One pair of servers on databases of their own; lanes run different scenarios at the same time. */
async function openLane(index: number) {
  const side = async (backend: string, port: number) => {
    const database = `solace_test_blood_parity_${port}`
    recreateDatabase(database)
    return { database, server: await startBackend(backend, { port, database, log: `parity-${port}.log` }) }
  }
  const [rust, blood] = await Promise.all([side("rust", firstPort + index * 2), side(values.backend, firstPort + index * 2 + 1)])
  return [rust, blood] as const
}
type Lane = Awaited<ReturnType<typeof openLane>>

let accepted = 0
interface Compared { operation: string; label: string; scenario: string; status: number; success: boolean; differences: string[] }

async function compare(scenario: Scenario, lane: Lane) {
  const now = new Date()
  const worlds = [new World(lane[0].server.url, lane[0].database, scenario.name, now), new World(lane[1].server.url, lane[1].database, scenario.name, now)] as const
  const failures: string[] = []
  await Promise.all(
    worlds.map(async (world, side) => {
      await world.clear()
      await scenario.run(world).catch((error: unknown) => failures.push(`${side === 0 ? "Rust" : "Blood"}: ${String(error).slice(0, 400)}`))
    }),
  )
  const [left, right] = [worlds[0].exchanges, worlds[1].exchanges]
  const answers: Compared[] = left.map((exchange, index) => {
    const other: Exchange | undefined = right[index]
    const operation = operationOf(exchange.route)
    const base = { operation, label: exchange.label, scenario: scenario.name, status: exchange.status, success: exchange.status < 400 }
    if (!other || other.label !== exchange.label) return { ...base, differences: ["Blood sent no such request"] }
    const found = [
      ...(exchange.status === other.status ? [] : [`status: Rust ${exchange.status}, Blood ${other.status}`]),
      ...differences(exchange.headers, other.headers, "header"),
      ...differences(exchange.body, other.body, "body"),
    ]
    const left = found.filter((line) => !ACCEPTED.some((a) => a.matches(exchange, line)))
    accepted += found.length - left.length
    return { ...base, differences: left }
  })
  const [rows, others] = await Promise.all([worlds[0].stored(), worlds[1].stored()])
  const stored = Object.keys(rows).flatMap((table) => {
    const [mine, theirs] = [rows[table] ?? [], others[table] ?? []]
    const missing = mine.filter((row) => !theirs.includes(row))
    const extra = theirs.filter((row) => !mine.includes(row))
    if (mine.length === theirs.length && missing.length === 0) return []
    const detail = missing[0] && extra[0] ? differences(JSON.parse(missing[0]), JSON.parse(extra[0])).slice(0, 5).join("; ") : (missing[0] ?? extra[0] ?? "").slice(0, 300)
    return [`${table}: ${mine.length} rows in Rust, ${theirs.length} in Blood; ${detail}`]
  })
  await Promise.all(worlds.map((world) => world.close()))
  return { scenario: scenario.name, answers, stored, failures }
}

const queue = scenarios.filter((s) => positionals.length === 0 || positionals.some((name) => s.name.startsWith(name)))
const count = queue.length
const results: Awaited<ReturnType<typeof compare>>[] = []
await Promise.all(
  Array.from({ length: Math.min(Number(values.lanes), count) }, async (_, index) => {
    const lane = await openLane(index)
    for (let next = queue.shift(); next; next = queue.shift()) results.push(await compare(next, lane))
    const exits = await Promise.all(lane.map((side) => side.server.stop()))
    if (exits.some((code) => code !== 0)) throw new Error(`a backend stopped with ${exits.join(" and ")}`)
  }),
)

const answers = results.flatMap((r) => r.answers)
const different = answers.filter((a) => a.differences.length > 0)
const byOperation = Object.fromEntries(
  [...new Set(answers.map((a) => a.operation))].map((operation) => {
    const mine = answers.filter((a) => a.operation === operation)
    return [operation, { requests: mine.length, successes: mine.filter((a) => a.success).length, different: mine.filter((a) => a.differences.length > 0).length }]
  }),
)
mkdirSync(ARTIFACTS, { recursive: true })
const report = { date: new Date().toISOString(), backend: values.backend, requests: answers.length, identical: answers.length - different.length, accepted: { count: accepted, reasons: ACCEPTED.map((a) => a.reason) }, operations: byOperation, stored: results.flatMap((r) => r.stored.map((line) => ({ scenario: r.scenario, line }))), failures: results.flatMap((r) => r.failures), different, answers: answers.map((a) => `${a.status} ${a.scenario} · ${a.label}`) }
writeFileSync(values.json ?? join(ARTIFACTS, "parity.json"), `${JSON.stringify(report, null, 1)}\n`)

const shown = values.verbose ? different : different.slice(0, 25)
for (const item of shown) console.log(`${item.scenario} · ${item.label}\n${item.differences.slice(0, 6).map((line) => `    ${line}`).join("\n")}`)
if (shown.length < different.length) console.log(`… and ${different.length - shown.length} more in ${values.json ?? ".local/artifacts/parity.json"}`)
for (const { scenario, line } of report.stored) console.log(`${scenario} · stored rows · ${line}`)
for (const line of report.failures) console.log(`failed: ${line}`)
console.log(`parity: ${report.identical} of ${report.requests} answers identical over ${Object.keys(byOperation).length} operations and ${results.length} scenarios; ${report.stored.length} tables differ; ${accepted} accepted differences`)
process.exit(different.length + report.stored.length + report.failures.length > 0 ? 1 : 0)
