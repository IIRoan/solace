// Two defences measured on both backends: addresses inside the network a user may not make the server fetch, and whether the time of a refused sign-in tells which accounts exist.
// usage: defences.ts [--backend blood-release] [--attempts 60] [--json file]; exits 1 when an inner address is reached.
import { writeFileSync } from "node:fs"
import { parseArgs } from "node:util"
import { authKey } from "../tests/parity/harness"
import { inLanes, worldsOf } from "./lanes"

const { values } = parseArgs({ options: { backend: { type: "string", default: "blood-release" }, attempts: { type: "string", default: "60" }, json: { type: "string" } } })
let reached = 0
/** Only a request for this path counts, because other programs on the machine look at new ports too. */
const SECRET = `/${crypto.randomUUID()}`
const listener = (hostname: string, port: number) => Bun.serve({ hostname, port, fetch: (request) => ((reached += Number(request.url.includes(SECRET))), new Response("<title>inside</title>", { headers: { "content-type": "text/html" } })) })
const four = listener("127.0.0.1", 0)
const port = four.port ?? 0
const six = listener("::1", port)

/** Every spelling of an address that is not on the public internet; nothing here leaves the machine even if a check fails. */
const HOSTS = [
  "127.0.0.1", "localhost", "localhost.", "LOCALHOST", "a.localhost", "127.1", "127.0.1", "127.255.255.254", "2130706433", "0x7f000001", "0x7f.0.0.1", "0177.0.0.1", "017700000001", "0", "0.0.0.0",
  "[::1]", "[::]", "[0:0:0:0:0:0:0:1]", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "[::127.0.0.1]", "[64:ff9b::7f00:1]", "[2002:7f00:1::]", "[fe80::1]", "[fc00::1]", "[fd12:3456::1]", "[ff02::1]", "[2001:db8::1]", "[100::1]",
  "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "100.64.0.1", "169.254.169.254", "169.254.169.254.", "192.0.0.1", "192.0.2.1", "198.18.0.1", "198.51.100.1", "203.0.113.1", "224.0.0.1", "240.0.0.1", "255.255.255.255",
  "１２７.0.0.1", "127。0。0。1", "user:secret@127.0.0.1", "example.com@127.0.0.1", "127.0.0.1#.example.com", "127.0.0.1?.example.com",
]
const median = (all: number[]) => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0
const inner: { url: string; rust: string; blood: string }[] = []
const refusals: Record<string, Record<string, number>> = {}

await inLanes(values.backend, 1, [
  async (lane) => {
    const worlds = worldsOf(lane, "defences")
    const users = []
    for (const world of worlds) {
      const ada = await world.account("ada")
      await world.sql`INSERT INTO list_access(user_id, granted_at) VALUES (${ada.userId}, now())`
      users.push(ada)
    }
    const [rust, blood] = users as [(typeof users)[0] & object, (typeof users)[0] & object]
    for (const host of HOSTS) {
      const at = /[#?]/.test(host) ? host.replace(/([#?])/, `:${port}${SECRET}$1`) : `${host}:${port}${SECRET}`
      const url = `http://${at}`
      const [r, b] = await Promise.all([rust, blood].map((user) => user.post("/api/lists/link-preview", { body: { url } })))
      const told = (answer: typeof r) => `${answer?.status} ${answer?.body?.message ?? ""}`.trim()
      inner.push({ url: url.replace(`:${port}${SECRET}`, "/"), rust: told(r), blood: told(b) })
    }
    for (const [side, world, user] of [["rust", worlds[0], rust], ["blood", worlds[1], blood]] as const) {
      const took: Record<"known" | "unknown", number[]> = { known: [], unknown: [] }
      for (let i = 0; i < Number(values.attempts); i++) {
        for (const kind of i % 2 ? (["known", "unknown"] as const) : (["unknown", "known"] as const)) {
          const email = kind === "known" ? user.email : `nobody-${i}@example.com`
          const from = performance.now()
          const answer = await fetch(`${world.url}/api/auth/sign-in/email`, { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:4100" }, body: JSON.stringify({ email, password: authKey("wrong") }) })
          await answer.arrayBuffer()
          if (answer.status !== 401) throw new Error(`a wrong password answered ${answer.status}`)
          took[kind].push(performance.now() - from)
        }
      }
      refusals[side] = { knownMs: Number(median(took.known).toFixed(1)), unknownMs: Number(median(took.unknown).toFixed(1)) }
    }
    for (const world of worlds) await world.close()
  },
])
await Promise.all([four.stop(true), six.stop(true)])
for (const row of inner) if (row.rust !== row.blood) console.log(`${row.url}: Rust ${row.rust} | Blood ${row.blood}`)
console.log(`defences: ${inner.length} inner addresses, ${inner.filter((r) => r.rust === r.blood).length} answered alike, ${reached} reached; refused sign-in, known / unknown account: Rust ${refusals.rust?.knownMs} / ${refusals.rust?.unknownMs} ms, Blood ${refusals.blood?.knownMs} / ${refusals.blood?.unknownMs} ms`)
if (values.json) writeFileSync(values.json, `${JSON.stringify({ date: new Date().toISOString(), reached, inner, refusals }, null, 1)}\n`)
process.exit(reached > 0 ? 1 : 0)
