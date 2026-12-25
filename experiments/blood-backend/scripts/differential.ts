// Sends equal random requests to the Rust reference and a Blood build and compares every answer, and every stored row after each sequence.
// usage: differential.ts [--backend blood|blood-release] [--seed 1] [--sequences 40] [--steps 150] [--lanes 4] [--json file] ; exits 1 on a difference.
import { writeFileSync } from "node:fs"
import { parseArgs } from "node:util"
import { ACCEPTED, type Json, differences, inOrder } from "../tests/parity/harness"
import { fuzzer } from "../tests/parity/fuzz"
import { planner } from "../tests/parity/scenarios/calendars"
import { type Lane, inLanes, worldsOf } from "./lanes"

const { values } = parseArgs({
  options: { backend: { type: "string", default: "blood-release" }, seed: { type: "string", default: "1" }, sequences: { type: "string", default: "40" }, steps: { type: "string", default: "150" }, lanes: { type: "string", default: "4" }, json: { type: "string" }, verbose: { type: "boolean", default: false } },
})
const [first, sequences, steps, lanes] = [Number(values.seed), Number(values.sequences), Number(values.steps), Number(values.lanes)]
interface Found { seed: number; step: number; operation: string; request: string; differences: string[] }
const found: Found[] = []
const byOperation: Record<string, { requests: number; successes: number; different: number }> = {}
const statuses: Record<number, number> = {}
/** Why the reference refused, so that the generator can be judged. */
const refusals: Record<string, number> = {}
/** An id with a slash, a control character or a space in it, or one ending in a dot: Blood's HTTP package refuses the path itself, without the API's headers. */
const ODD_PATH = /%(2F|5C|[01][0-9A-F]|20|7F|C2%A0|E2%80%8)|\.(?=\/|$)/i
let refusedEarlier = 0
let requests = 0
let rows = 0

async function sequence(seed: number, lane: Lane) {
  const worlds = worldsOf(lane, `fuzz-${seed}`)
  for (const world of worlds) world.loose = true
  const users = await Promise.all(
    worlds.map(async (world) => {
      await world.clear()
      const [ada, bob] = [await planner(world), await planner(world, "bob")]
      for (const { user } of [ada, bob]) await world.sql`INSERT INTO list_access(user_id, granted_at) VALUES (${user.userId}, now())`
      return [ada, bob] as const
    }),
  )
  const made = fuzzer(seed, worlds)
  // Ada's come last, because newer ids are picked more often.
  for (const who of [1, 0] as const) made.learn({ id: users[0]?.[who].calendarId ?? "" }, { id: users[1]?.[who].calendarId ?? "" }, "calendars")
  for (const world of worlds) world.exchanges.length = 0
  for (let step = 0; step < steps; step++) {
    const request = made.next()
    const [rust, blood] = await Promise.all(([0, 1] as const).map((side) => made.run((users[side] as (typeof users)[0])[request.by === 0 ? 0 : 1].user, request, side)))
    const [left, right] = [worlds[0].exchanges[step], worlds[1].exchanges[step]]
    if (!rust || !blood || !left || !right) throw new Error("an answer is missing")
    const tally = (byOperation[request.operation.id] ??= { requests: 0, successes: 0, different: 0 })
    tally.requests++
    requests++
    statuses[left.status] = (statuses[left.status] ?? 0) + 1
    if (left.status < 400) tally.successes++
    else {
      const reason = `${request.operation.id}: ${left.status} ${String((left.body as { message?: string } | null)?.message ?? "").slice(0, 120)}${values.verbose ? ` ${JSON.stringify((left.body as { details?: Json } | null)?.details ?? "").slice(0, 200)}` : ""}`
      refusals[reason] = (refusals[reason] ?? 0) + 1
      if (values.verbose) console.log(`${seed}.${step} ${reason} ← ${left.label}`)
    }
    const lines = [...(left.status === right.status ? [] : [`status: Rust ${left.status}, Blood ${right.status}`]), ...differences(left.headers, right.headers, "header"), ...differences(left.body, right.body, "body")].filter((line) => !ACCEPTED.some((a) => a.matches(left, line)))
    if (lines.length > 0 && left.status >= 400 && (right.status === 400 || right.status === 404) && ODD_PATH.test(request.path.split("?")[0] ?? "")) {
      refusedEarlier++
      // Such an answer has no request id; naming one keeps both sides' numbers in step.
      while (worlds[1].named < worlds[0].named) worlds[1].text(crypto.randomUUID())
    } else if (lines.length > 0) {
      tally.different++
      found.push({ seed, step, operation: request.operation.id, request: left.label, differences: lines })
      // From here on the sides hold different rows or number their ids differently, so every later answer would differ too.
      if (left.status < 400 || right.status < 400 || worlds[0].named !== worlds[1].named) {
        await Promise.all(worlds.map((world) => world.close()))
        return
      }
    } else if (left.status < 400) {
      const place = request.operation.path.includes("/trash") ? "trash" : (request.operation.path.split("/")[2] ?? "")
      made.learn(inOrder(rust.body as Json, true), inOrder(blood.body as Json, true), place === "recurring" ? "events" : place)
      if (request.operation.method === "DELETE") made.forget(request)
    }
  }
  const [mine, theirs] = await Promise.all([worlds[0].stored(), worlds[1].stored()])
  for (const table of Object.keys(mine)) {
    const [a, b] = [mine[table] ?? [], theirs[table] ?? []]
    rows += a.length
    const [missing, extra] = [a.find((row) => !b.includes(row)), b.find((row) => !a.includes(row))]
    if (a.length === b.length && !missing) continue
    found.push({ seed, step: steps, operation: `table ${table}`, request: `${a.length} rows in Rust, ${b.length} in Blood`, differences: missing && extra ? differences(JSON.parse(missing) as Json, JSON.parse(extra) as Json).slice(0, 5) : [(missing ?? extra ?? "").slice(0, 300)] })
  }
  await Promise.all(worlds.map((world) => world.close()))
}

const started = performance.now()
await inLanes(values.backend, lanes, Array.from({ length: sequences }, (_, i) => (lane: Lane) => sequence(first + i, lane)))
const report = { date: new Date().toISOString(), backend: values.backend, seeds: [first, first + sequences - 1], steps, requests, refusedEarlier, storedRows: rows, seconds: Math.round((performance.now() - started) / 1000), statuses, operations: byOperation, refusals, different: found }
if (values.json) writeFileSync(values.json, `${JSON.stringify(report, null, 1)}\n`)

const groups = Map.groupBy(found, (f) => `${f.operation} · ${(f.differences[0] ?? "").replace(/\/\d+/g, "/n").slice(0, 220)}`)
for (const [name, items] of [...groups].sort((a, b) => b[1].length - a[1].length).slice(0, values.verbose ? 1000 : 25)) console.log(`${items.length}× ${name}\n    seed ${items[0]?.seed} step ${items[0]?.step}: ${items[0]?.request.slice(0, 500)}`)
console.log(`differential: ${requests - found.filter((f) => !f.operation.startsWith("table")).length} of ${requests} answers equal over ${Object.keys(byOperation).length} operations and ${sequences} sequences, ${rows} stored rows compared, ${refusedEarlier} odd paths refused by the HTTP package, ${found.filter((f) => f.operation.startsWith("table")).length} tables differ; statuses ${JSON.stringify(statuses)}`)
process.exit(found.length > 0 ? 1 : 0)
