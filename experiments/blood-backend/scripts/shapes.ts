// How both backends behave as load and data grow: more clients, a fixed arrival rate, heavy beside light requests, and accounts with thousands of events.
// usage: shapes.ts [--only clients,rate,beside,data] [--json file]; the servers take turns on the same two cores with 1 GB.
import { writeFileSync } from "node:fs"
import { parseArgs } from "node:util"
import { psql } from "./lib"
import { account, calm, clients, oha, openServer, spread } from "./under-load"

const { values } = parseArgs({ options: { only: { type: "string", default: "" }, json: { type: "string" } } })
const wanted = (name: string) => values.only === "" || values.only.split(",").includes(name)
const cores = process.env.SOLACE_FAULTS_CORES ?? "0-1"
const firstPort = Number(process.env.SOLACE_FAULTS_PORT ?? 16260)

const SIZES = [200, 1000, 5000, 9000]
const LISTED = "/api/events?start=2030-01-01T00:00:00.000Z&end=2030-12-30T00:00:00.000Z"

async function open(kind: string, port: number) {
  const server = await openServer(kind, port, { cores })
  return { ...server, ...(await account(server)), url: server.server.url }
}
type Side = Awaited<ReturnType<typeof open>>
const sides: [Side, Side] = [await open("rust", firstPort), await open("blood-release", firstPort + 1)]
const report: Record<string, { rust: unknown; blood: unknown }> = {}
/** One side after the other, so neither shares its cores with the other. */
async function both(name: string, measure: (side: Side) => Promise<unknown>) {
  calm()
  const rust = await measure(sides[0])
  calm()
  const blood = await measure(sides[1])
  report[name] = { rust, blood }
  console.log(`${name}\n  rust  ${JSON.stringify(rust)}\n  blood ${JSON.stringify(blood)}`)
}
const brief = ({ rps, p50, p99, statuses, errors }: Awaited<ReturnType<typeof oha>>) => ({ rps, p50, p99, refused: Object.entries(statuses).reduce((sum, [status, n]) => sum + (status === "200" ? 0 : n), errors) })

for (const side of sides) await oha(`${side.url}/api/calendars`, 32, 1, side.headers)
for (const count of [1, 4, 16, 64, 256, 512]) {
  if (wanted("clients")) await both(`${count} clients`, async (side) => ({ ...brief(await oha(`${side.url}/api/calendars`, count, 2, side.headers)), memoryMb: side.memory() }))
}
for (const rate of [500, 1500, 3000, 4500, 6000]) {
  if (wanted("rate")) await both(`${rate} requests arriving a second`, async (side) => brief(await oha(`${side.url}/api/calendars`, 200, 3, side.headers, rate)))
}
if (wanted("beside")) {
  for (const heavy of [0, 4, 32]) {
    await both(`light requests beside ${heavy} clients asking for a month`, async (side) => {
      const flood = heavy > 0 ? clients(heavy, `${side.url}/api/events?start=2026-06-01T00:00:00.000Z&end=2026-06-30T00:00:00.000Z`, { headers: side.headers }) : undefined
      const light = clients(4, `${side.url}/api/auth/get-session`, { headers: side.headers }, 5)
      await Bun.sleep(2500)
      const [seen, months] = [spread(await light.stop()), (await flood?.stop())?.length ?? 0]
      return { ...seen, monthsPerSecond: Math.round(months / 2.5) }
    })
  }
}
if (wanted("data")) {
  let before = 0
  for (const size of SIZES) {
    for (const side of sides) {
      psql(side.database, `INSERT INTO calendar_event(id, title, start, "end", user_id, calendar_id, encrypted_content, encryption_state, encryption_key_version, updated_at)
        SELECT 'grown-' || g, '', '2030-01-01'::timestamp + g * interval '50 minutes', '2030-01-01'::timestamp + g * interval '50 minutes' + interval '1 hour', '${side.userId}', '${side.calendarId}', '${"A".repeat(420)}', 'encrypted', 2, now() FROM generate_series(${before + 1}, ${size}) g; ANALYZE calendar_event;`)
    }
    before = size
    await both(`an account with ${size} events`, async (side) => {
      const ask = async (path: string, times: number) => {
        const took: number[] = []
        let bytes = 0
        for (let i = 0; i < times; i++) {
          const from = performance.now()
          const answer = await fetch(side.url + path, { headers: side.headers })
          bytes = (await answer.arrayBuffer()).byteLength
          if (!answer.ok) throw new Error(`${path} answered ${answer.status}`)
          took.push(performance.now() - from)
        }
        return { ms: Number((took.sort((a, b) => a - b)[Math.floor(times / 2)] ?? 0).toFixed(1)), kb: Math.round(bytes / 1024) }
      }
      const listing = await ask(LISTED, 9)
      const page = await ask("/api/events/search-corpus?limit=200", 15)
      const upgrades = await ask("/api/e2ee/upgrades", 9)
      const memoryMb = side.memory()
      const eight = clients(8, side.url + LISTED, { headers: side.headers })
      await Bun.sleep(1500)
      const busy = spread(await eight.stop())
      return { listing, page, upgrades, memoryMb, eightClients: { ...busy, peakMemoryMb: side.peakMemory() } }
    })
  }
  await Bun.sleep(5000)
  await both("memory five seconds later", async (side) => side.memory())
}
for (const side of sides) await side.server.stop()
if (values.json) writeFileSync(values.json, `${JSON.stringify({ date: new Date().toISOString(), experiments: report }, null, 1)}\n`)
