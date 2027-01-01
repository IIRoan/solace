// The JMAP relay against a mail server that misbehaves on purpose. `BACKEND=rust` runs the same against the reference.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { connect } from "node:net"
import { type Backend, recreateDatabase, startBackend } from "../../scripts/lib"

const kind = process.env.BACKEND ?? "blood"
const port = Number(process.env.SOLACE_PROCESS_PORT ?? 16060) + 5
const database = `solace_test_blood_proxy_${port}`
const MIB = 1024 * 1024
const seen: { method: string; url: string; headers: Record<string, string>; body: string }[] = []
let hungUp = 0
let server: Backend

/** `megabytes` of zeros in chunks, as fast as the reader takes them. */
function zeros(megabytes: number) {
  let left = megabytes * 16
  return new ReadableStream({
    pull(controller) {
      if (left-- <= 0) return controller.close()
      controller.enqueue(new Uint8Array(MIB / 16))
    },
  })
}

const mail = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url)
    const body = await request.text()
    seen.push({ method: request.method, url: url.pathname + url.search, headers: Object.fromEntries(request.headers), body })
    if (request.headers.get("authorization") !== "Bearer good") return Response.json({ status: 401 }, { status: 401, headers: { "content-type": "application/problem+json" } })
    const loud = { "content-type": "application/pdf", "cache-control": "private, immutable", "x-solace-gate": "leaked", "set-cookie": "upstream=1", server: "stalwart" }
    if (url.pathname === "/jmap/session") return Response.json({ username: "ada@solace.test" }, { headers: { "x-solace-gate": "leaked" } })
    if (url.pathname === "/.well-known/jmap") return new Response(null, { status: 307, headers: { location: "/jmap/session" } })
    if (url.pathname.startsWith("/jmap/download/a/big/")) return new Response(zeros(48), { headers: loud })
    if (url.pathname.startsWith("/jmap/download/a/loop/")) return new Response(null, { status: 302, headers: { location: request.url } })
    if (url.pathname.startsWith("/jmap/download/a/away/")) return new Response(null, { status: 302, headers: { location: "http://localhost:1/jmap/session" } })
    if (url.pathname.startsWith("/jmap/download/")) return new Response(url.pathname, { headers: loud })
    if (url.pathname.startsWith("/jmap/upload/a/see-other")) return new Response(null, { status: 303, headers: { location: "/jmap/session" } })
    if (url.pathname.startsWith("/jmap/upload/a/moved")) return new Response(null, { status: 308, headers: { location: "/jmap/upload/a/" } })
    if (url.pathname.startsWith("/jmap/upload/")) return Response.json({ size: body.length })
    if (url.pathname.startsWith("/jmap/eventsource")) {
      let count = 0
      let timer: Timer
      const events = new ReadableStream({
        start(controller) {
          timer = setInterval(() => controller.enqueue(`event: state\ndata: ${++count}\n\n`), 100)
        },
        cancel() {
          clearInterval(timer)
          hungUp++
        },
      })
      return new Response(events, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } })
    }
    if (body.includes("huge")) return new Response(zeros(6), { headers: { "content-type": "application/json" } })
    return Response.json({ methodResponses: [] })
  },
})

beforeAll(async () => {
  recreateDatabase(database)
  server = await startBackend(kind, { port, database, log: `proxy-${port}.log`, env: { STALWART_BASE_URL: `http://127.0.0.1:${mail.port}` } })
}, 60_000)
afterAll(async () => {
  await server?.stop()
  await mail.stop(true)
})

const relay = (path: string, init: RequestInit = {}) => fetch(`${server.url}/api/mail/jmap${path}`, { ...init, headers: { authorization: "Bearer good", ...init.headers } })
const jmap = (...methods: string[]) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ methodCalls: methods.map((m, i) => [m, { huge: true }, `${i}`]) }) })
const memory = () => Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${server.pid}/status`, "utf8"))?.[1]) / 1024
async function length(answer: Response) {
  let total = 0
  for await (const chunk of answer.body as unknown as AsyncIterable<Uint8Array>) total += chunk.length
  return total
}
function relayedOnly(answer: Response) {
  for (const name of ["x-solace-gate", "set-cookie", "server"]) expect(answer.headers.get(name)).toBeNull()
  expect(answer.headers.get("x-content-type-options")).toBe("nosniff")
  expect(answer.headers.get("access-control-allow-credentials")).toBe("true")
  expect(answer.headers.get("server-timing")).toContain('auth_source;desc="client-bearer", retry;desc="0"')
}

test("a small answer keeps its type and caching and loses every other header", async () => {
  const answer = await relay("/jmap/download/a/b/report.pdf?accept=application/pdf", { headers: { cookie: "private=1", "x-solace-gate": "forged", accept: "application/pdf", "x-custom": "1" } })
  expect(await answer.text()).toBe("/jmap/download/a/b/report.pdf")
  expect([answer.headers.get("content-type"), answer.headers.get("cache-control")]).toEqual(["application/pdf", "private, immutable"])
  relayedOnly(answer)
  const { headers, url } = seen.at(-1)!
  expect(url).toBe("/jmap/download/a/b/report.pdf?accept=application/pdf")
  expect(headers.accept).toBe("application/pdf")
  for (const name of ["cookie", "x-solace-gate", "x-custom"]) expect(headers[name]).toBeUndefined()
})

test("downloads of any size are streamed with the same headers and in little memory", async () => {
  const before = memory()
  const answers = await Promise.all(Array.from({ length: 6 }, () => relay("/jmap/download/a/big/x.pdf", { headers: { origin: "http://localhost:4100" } })))
  for (const answer of answers) {
    expect(answer.status).toBe(200)
    expect([answer.headers.get("content-type"), answer.headers.get("cache-control")]).toEqual(["application/pdf", "private, immutable"])
    expect(answer.headers.get("access-control-allow-origin")).toBe("http://localhost:4100")
    relayedOnly(answer)
  }
  expect(await Promise.all(answers.map(length))).toEqual(Array(6).fill(48 * MIB))
  expect(memory() - before).toBeLessThan(96)
}, 60_000)

test("a client that leaves a download does not disturb the next one", async () => {
  for (let i = 0; i < 10; i++) {
    const controller = new AbortController()
    const answer = await relay("/jmap/download/a/big/x.pdf", { signal: controller.signal })
    await answer.body!.getReader().read()
    controller.abort()
  }
  expect((await relay("/jmap/session")).status).toBe(200)
}, 30_000)

test("events arrive as they happen, and hanging up reaches the mail server", async () => {
  const controller = new AbortController()
  const answer = await relay("/jmap/eventsource/?types=*&closeafter=no&ping=30", { signal: controller.signal })
  expect([answer.status, answer.headers.get("content-type"), answer.headers.get("cache-control")]).toEqual([200, "text/event-stream", "no-store"])
  relayedOnly(answer)
  const reader = answer.body!.getReader()
  let text = ""
  const started = Date.now()
  while (!text.includes("data: 3")) text += new TextDecoder().decode((await reader.read()).value)
  expect(Date.now() - started).toBeLessThan(2_000)
  controller.abort()
  for (let i = 0; i < 100 && hungUp === 0; i++) await Bun.sleep(50)
  expect(hungUp).toBe(1)
  expect(seen.at(-1)!.url).toBe("/jmap/eventsource/?types=*&closeafter=no&ping=30")
}, 30_000)

test("a refused token is answered as the mail server answers it", async () => {
  for (const path of ["/jmap/eventsource/", "/jmap/session"]) {
    const answer = await relay(path, { headers: { authorization: "Bearer bad" } })
    expect([answer.status, answer.headers.get("content-type")]).toEqual([401, "application/problem+json"])
    expect(answer.headers.get("server-timing")).toContain('retry;desc="1"')
  }
})

test("a long answer to a read is relayed whole", async () => {
  const answer = await relay("/jmap/", jmap("Email/get"))
  expect([answer.status, await length(answer)]).toEqual([200, 6 * MIB])
  expect(answer.headers.get("server-timing")).toContain('op;desc="Email/get"')
  expect(await length(await relay("/jmap", jmap("Email/set", "Email/get")))).toBe(6 * MIB)
  expect(seen.filter((s) => s.body.includes("Email/set")).length).toBe(1)
})

test("same-origin redirects are followed and others refused", async () => {
  expect(await (await relay("/.well-known/jmap")).json()).toEqual({ username: "ada@solace.test" })
  const refusal = async (path: string) => {
    const answer = await relay(path)
    const { message, error } = await answer.json()
    return [answer.status, error, message]
  }
  expect(await refusal("/jmap/download/a/loop/x")).toEqual([400, "Bad request", "Too many upstream redirects."])
  expect(await refusal("/jmap/download/a/away/x")).toEqual([400, "Bad request", "Redirect target is not allowed."])
  expect(await (await relay("/jmap/upload/a/moved/", { method: "POST", body: "12345" })).json()).toEqual({ size: 5 })
  expect(await (await relay("/jmap/upload/a/see-other/", { method: "POST", body: "12345" })).json()).toEqual({ username: "ada@solace.test" })
  expect([seen.at(-1)!.method, seen.at(-1)!.body]).toEqual(["GET", ""])
})

test("names with encoded characters reach the mail server as one path", async () => {
  const names = [["a%20b.eml", "a%20b.eml"], ["a%2Fb.eml", "a/b.eml"], ["%C3%A9.txt", "%C3%A9.txt"], ["100%25.txt", "100%.txt"]]
  // Blood's router matches no segment that ends in a dot or a space.
  if (kind === "rust") names.push(["dot.", "dot."])
  for (const [name, reached] of names) {
    const answer = await relay(`/jmap/download/a/b/${name}`)
    // A lone percent sign may arrive escaped or not.
    expect([name, answer.status, (await answer.text()).replaceAll("%25", "%")]).toEqual([name, 200, `/jmap/download/a/b/${reached}`])
  }
})

/** The status line of a request whose path no client library would leave alone. */
const raw = (path: string) =>
  new Promise<string>((resolve) => {
    const socket = connect(port, "127.0.0.1")
    let text = ""
    socket.on("data", (data) => (text += data)).on("close", () => resolve(text.split("\r\n")[0] ?? ""))
    socket.write(`GET ${path} HTTP/1.1\r\nhost: localhost\r\nauthorization: Bearer good\r\nconnection: close\r\n\r\n`)
  })

test("no spelling of a path leaves the allowlist", async () => {
  const count = seen.length
  for (const path of ["../../admin", "%2e%2e/%2e%2e/admin", "..%2f..%2fadmin", "%2e%2e%2fadmin", "upload%5c..%5cadmin", "upload/..%2f..%2fadmin", "upload/../../admin", "download/a/b/..%2f..%2f..%2f..%2fadmin", "%2fadmin", "sessions", "admin"]) {
    expect(await raw(`/api/mail/jmap/jmap/${path}`)).toMatch(/ 40[04] /)
  }
  expect(seen.length).toBe(count)
})

test("bodies over the limit are refused before the mail server sees them", async () => {
  expect(await (await relay("/jmap/upload/a/", { method: "POST", body: "x".repeat(4_400_000) })).json()).toEqual({ size: 4_400_000 })
  const count = seen.length
  const answer = await relay("/jmap/upload/a/", { method: "POST", body: "x".repeat(4_600_000) })
  expect([answer.status, (await answer.json()).message]).toEqual([413, "Request body is too large."])
  expect(seen.length).toBe(count)
})

test("an unreachable mail server is a 503 that names no address", async () => {
  const lost = await startBackend(kind, { port: port + 1, database, migrate: false, log: `proxy-${port + 1}.log`, env: { STALWART_BASE_URL: "http://127.0.0.1:1" } })
  const answer = await fetch(`${lost.url}/api/mail/jmap/jmap/session`, { headers: { authorization: "Bearer good" } })
  const stopped = await lost.stop()
  const { error, message } = await answer.json()
  expect([answer.status, error]).toEqual([503, "Mail server unreachable"])
  expect(message).toStartWith("Could not connect to the mail server: ")
  expect(message).not.toContain("127.0.0.1")
  expect(stopped).toBe(0)
}, 30_000)
