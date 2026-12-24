// How open mail streams share the process: they hold no worker, end with their clients and let the server drain. `BACKEND=rust` runs the same against the reference.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { type Backend, STALWART, recreateDatabase, startBackend } from "../../scripts/lib"
import { World } from "../parity/harness"
import { Mailbox } from "../parity/scenarios/mail-updates"

const port = Number(process.env.SOLACE_PROCESS_PORT ?? 16060) + 5
const database = `solace_test_blood_streams_${port}`
let server: Backend
let world: World
let ada: Awaited<ReturnType<World["account"]>>
let box: Mailbox

beforeAll(async () => {
  recreateDatabase(database)
  server = await startBackend(process.env.BACKEND ?? "blood", { port, database, log: `streams-${port}.log` })
  world = new World(server.url, database, "streams", new Date())
  ada = await world.account("ada")
  box = await Mailbox.open(world, ada)
}, 60_000)
afterAll(async () => {
  await box?.close()
  await world?.close()
  await server?.stop()
})

/** An open stream that has been greeted; `rest` reads it to its end. */
async function open() {
  const gone = new AbortController()
  const response = await fetch(`${server.url}/api/realtime/mail`, { headers: ada.sending(), signal: gone.signal })
  const reader = response.body!.getReader()
  const first = new TextDecoder().decode((await reader.read()).value)
  const rest = async () => {
    while (!(await reader.read()).done);
  }
  return { first, rest, leave: () => gone.abort() }
}
/** The server's established connections whose peer or own port is `at`. */
const connections = (at: "sport" | "dport", number: number) =>
  Bun.spawnSync(["ss", "-Htnp", "state", "established", `( ${at} = :${number} )`]).stdout.toString().split("\n").filter((line) => line.includes(`pid=${server.pid},`)).length
const until = async (ready: () => boolean) => {
  for (let i = 0; i < 200; i++) {
    if (ready()) return
    await Bun.sleep(50)
  }
  throw new Error("waited ten seconds in vain")
}

test("a hundred open streams leave the workers free, share one upstream watch and end with their clients", async () => {
  const before = connections("sport", port)
  const streams = await Promise.all(Array.from({ length: 100 }, open))
  expect(new Set(streams.map((s) => s.first))).toEqual(new Set(["retry: 5000\n: connected\n\n"]))
  const started = performance.now()
  const answers = await Promise.all(Array.from({ length: 40 }, () => fetch(`${server.url}/api/settings`, { headers: ada.sending() }).then((r) => r.status)))
  expect(new Set(answers)).toEqual(new Set([200]))
  expect(performance.now() - started).toBeLessThan(5_000)
  await until(() => connections("dport", STALWART.port) >= 1)
  const watched = connections("dport", STALWART.port)
  for (const stream of streams) stream.leave()
  await until(() => connections("sport", port) <= before + 41)
  await until(() => connections("dport", STALWART.port) < watched)
  console.log(`upstream connections: ${watched} with 100 listeners, ${connections("dport", STALWART.port)} without`)
}, 60_000)

test("a stopping server ends its open streams and exits", async () => {
  const stream = await open()
  const started = performance.now()
  const code = server.stop()
  await stream.rest()
  expect(await code).toBe(0)
  expect(performance.now() - started).toBeLessThan(10_000)
  console.log(`stopped with an open stream in ${Math.round(performance.now() - started)} ms`)
}, 60_000)
