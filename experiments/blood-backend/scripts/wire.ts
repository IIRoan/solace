// Writes odd, ambiguous and broken HTTP straight to a socket of both backends and compares how each reads it.
// usage: wire.ts [--backend blood-release] [--json file] [--verbose]
import { writeFileSync } from "node:fs"
import { connect } from "node:net"
import { parseArgs } from "node:util"
import { inLanes } from "./lanes"

const { values } = parseArgs({ options: { backend: { type: "string", default: "blood-release" }, json: { type: "string" }, verbose: { type: "boolean", default: false } } })
const get = (lines: string[] = [], path = "/api/health", method = "GET", version = "HTTP/1.1") => [`${method} ${path} ${version}`, "Host: localhost", ...lines, "", ""].join("\r\n")
const post = (lines: string[], body: string) => ["POST /api/auth/sign-in/email HTTP/1.1", "Host: localhost", "Origin: http://localhost:4100", "Content-Type: application/json", ...lines, "", body].join("\r\n")
const next = get(["Connection: close"], "/api/account/signup-config")

/** What follows this waits until the server says 100 Continue. */
const HELD = "\u0001"
/** What a careful server does: `refuse` the message, read it as `one` request or as `two`; `either` when the standard leaves it open. */
type Wanted = "refuse" | "one" | "two" | "either"
const CASES: Record<string, Record<string, [bytes: string, wanted: Wanted]>> = {
  "where a request ends": {
    "Content-Length and Transfer-Encoding together": [post(["Content-Length: 4", "Transfer-Encoding: chunked"], `0\r\n\r\n${next}`), "refuse"],
    "Transfer-Encoding before Content-Length": [post(["Transfer-Encoding: chunked", "Content-Length: 4"], `0\r\n\r\n${next}`), "refuse"],
    "two different Content-Lengths": [post(["Content-Length: 2", "Content-Length: 3"], `{}${next}`), "refuse"],
    "the same Content-Length twice": [post(["Content-Length: 2", "Content-Length: 2"], `{}${next}`), "either"],
    "Content-Length as a list": [post(["Content-Length: 2, 2"], `{}${next}`), "either"],
    "Content-Length: +2": [post(["Content-Length: +2"], `{}${next}`), "refuse"],
    "Content-Length: -1": [post(["Content-Length: -1"], `{}${next}`), "refuse"],
    "Content-Length: 0x2": [post(["Content-Length: 0x2"], `{}${next}`), "refuse"],
    "Content-Length: 2 with a trailing word": [post(["Content-Length: 2 a"], `{}${next}`), "refuse"],
    "Content-Length beyond 64 bits": [post(["Content-Length: 18446744073709551618"], `{}${next}`), "refuse"],
    "an empty Content-Length": [post(["Content-Length:"], `{}${next}`), "refuse"],
    "a space before the colon": [post(["Content-Length : 2"], `{}${next}`), "refuse"],
    "Transfer-Encoding: xchunked": [post(["Transfer-Encoding: xchunked"], `2\r\n{}\r\n0\r\n\r\n${next}`), "refuse"],
    "Transfer-Encoding: chunked, identity": [post(["Transfer-Encoding: chunked, identity"], `2\r\n{}\r\n0\r\n\r\n${next}`), "refuse"],
    "Transfer-Encoding: gzip, chunked": [post(["Transfer-Encoding: gzip, chunked"], `2\r\n{}\r\n0\r\n\r\n${next}`), "either"],
    "Transfer-Encoding in two lines": [post(["Transfer-Encoding: chunked", "Transfer-Encoding: identity"], `2\r\n{}\r\n0\r\n\r\n${next}`), "refuse"],
    "a tab before chunked": [post(["Transfer-Encoding:\tchunked"], `2\r\n{}\r\n0\r\n\r\n${next}`), "either"],
    "a vertical tab before chunked": [post(["Transfer-Encoding: \u000bchunked"], `2\r\n{}\r\n0\r\n\r\n${next}`), "refuse"],
    "ChUnKeD": [post(["Transfer-Encoding: ChUnKeD"], `2\r\n{}\r\n0\r\n\r\n${next}`), "two"],
    "chunked in HTTP/1.0": [post(["Transfer-Encoding: chunked", "Connection: keep-alive"], `2\r\n{}\r\n0\r\n\r\n${next}`).replace("HTTP/1.1", "HTTP/1.0"), "either"],
    "a body with GET": [`${get(["Content-Length: 5"])}hello${next}`, "two"],
  },
  chunks: {
    "well-formed": [post(["Transfer-Encoding: chunked"], `1\r\n{\r\n1\r\n}\r\n0\r\n\r\n${next}`), "two"],
    "with an extension": [post(["Transfer-Encoding: chunked"], `2;name=value\r\n{}\r\n0\r\n\r\n${next}`), "two"],
    "with a line feed in the extension": [post(["Transfer-Encoding: chunked"], `2;a\n{}\r\n0\r\n\r\n${next}`), "refuse"],
    "with a trailer": [post(["Transfer-Encoding: chunked"], `2\r\n{}\r\n0\r\nX-Trailer: 1\r\n\r\n${next}`), "two"],
    "size 0x2": [post(["Transfer-Encoding: chunked"], `0x2\r\n{}\r\n0\r\n\r\n${next}`), "refuse"],
    "size with a sign": [post(["Transfer-Encoding: chunked"], `+2\r\n{}\r\n0\r\n\r\n${next}`), "refuse"],
    "size beyond 64 bits": [post(["Transfer-Encoding: chunked"], `10000000000000002\r\n{}\r\n0\r\n\r\n${next}`), "refuse"],
    "an empty size": [post(["Transfer-Encoding: chunked"], `\r\n{}\r\n0\r\n\r\n${next}`), "refuse"],
    "only line feeds": [post(["Transfer-Encoding: chunked"], `2\n{}\n0\n\n${next}`), "refuse"],
    "data longer than its size": [post(["Transfer-Encoding: chunked"], `1\r\n{}\r\n0\r\n\r\n${next}`), "refuse"],
    "a space after the size": [post(["Transfer-Encoding: chunked"], `2 \r\n{}\r\n0\r\n\r\n${next}`), "either"],
  },
  "header lines": {
    "only line feeds": [get().replaceAll("\r\n", "\n"), "either"],
    "a lone carriage return": [`GET /api/health HTTP/1.1\r\nHost: localhost\r\nX-A: b\rX-B: c\r\n\r\n`, "refuse"],
    "a NUL in a value": [get(["X-A: a\u0000b"]), "refuse"],
    "a folded line": [get(["X-A: a", " b"]), "refuse"],
    "a space first": [`GET /api/health HTTP/1.1\r\n Host: localhost\r\n\r\n`, "refuse"],
    "no colon": [get(["nonsense"]), "refuse"],
    "an empty name": [get([": value"]), "refuse"],
    "a name with a bracket": [get(["X[a]: 1"]), "refuse"],
    "bytes above ASCII in a value": [get(["X-A: \u00e9"]), "one"],
    "no Host": ["GET /api/health HTTP/1.1\r\n\r\n", "refuse"],
    "two Hosts": [get(["Host: other"]), "refuse"],
    "a Host with a path": ["GET /api/health HTTP/1.1\r\nHost: localhost/evil\r\n\r\n", "refuse"],
    "99 headers": [get(Array.from({ length: 97 }, (_, i) => `X-${i}: 1`)), "one"],
    "300 headers": [get(Array.from({ length: 300 }, (_, i) => `X-${i}: 1`)), "either"],
    "a header of 7 KB": [get([`X-A: ${"a".repeat(7_000)}`]), "one"],
    "a header of 100 KB": [get([`X-A: ${"a".repeat(100_000)}`]), "either"],
    "headers of 2 MB": [get(Array.from({ length: 80 }, (_, i) => `X-${i}: ${"a".repeat(25_000)}`)), "refuse"],
  },
  "request lines": {
    "a blank line first": [`\r\n${get()}`, "one"],
    "HTTP/1.0": ["GET /api/health HTTP/1.0\r\n\r\n", "one"],
    "HTTP/1.2": [get([], "/api/health", "GET", "HTTP/1.2"), "either"],
    "HTTP/2.0 in text": [get([], "/api/health", "GET", "HTTP/2.0"), "refuse"],
    "HTTP/0.9": ["GET /api/health\r\n", "refuse"],
    "no version": ["GET /api/health\r\nHost: localhost\r\n\r\n", "refuse"],
    "two spaces": ["GET  /api/health HTTP/1.1\r\nHost: localhost\r\n\r\n", "refuse"],
    "a tab for a space": ["GET\t/api/health\tHTTP/1.1\r\nHost: localhost\r\n\r\n", "refuse"],
    "a lower-case method": [get([], "/api/health", "get"), "either"],
    "an unknown method": [get([], "/api/health", "BREW"), "either"],
    "a method with a bracket": [get([], "/api/health", "GE[T"), "refuse"],
    "a method of 1,000 letters": [get([], "/api/health", "A".repeat(1000)), "either"],
    "a whole address": [get([], "http://localhost/api/health"), "one"],
    "a whole address elsewhere": [get([], "http://evil.example/api/health"), "either"],
    "an asterisk": [get([], "*", "OPTIONS"), "either"],
    "CONNECT": ["CONNECT evil.example:443 HTTP/1.1\r\nHost: evil.example:443\r\n\r\n", "either"],
    "TRACE": [get([], "/api/health", "TRACE"), "either"],
    "a path without a slash": [get([], "api/health"), "refuse"],
    "a fragment": [get([], "/api/health#x"), "either"],
    "bytes above ASCII in the path": [get([], "/api/h\u00e9alth"), "either"],
    "a NUL in the path": [get([], "/api/health\u0000"), "refuse"],
    "dots": [get([], "/api/x/../health"), "either"],
    "encoded dots": [get([], "/api/%2e%2e/api/health"), "either"],
    "two slashes": [get([], "//api/health"), "either"],
    "a broken escape": [get([], "/api/%zz"), "either"],
    "an address of 60 KB": [get([], `/api/health?a=${"a".repeat(60_000)}`), "either"],
    "an address of 2 MB": [get([], `/api/health?a=${"a".repeat(2_000_000)}`), "refuse"],
  },
  connections: {
    "three requests in one packet": [get() + get() + next, "either"],
    "HEAD, then GET": [get([], "/api/health", "HEAD") + next, "two"],
    "Expect: 100-continue": [post(["Content-Length: 2", "Expect: 100-continue"], `{}${next}`), "either"],
    "Expect: 100-continue, holding the body back": [post(["Content-Length: 2", "Expect: 100-continue"], `${HELD}{}${next}`), "two"],
    "an unknown expectation": [post(["Content-Length: 2", "Expect: tea"], `{}${next}`), "either"],
    "Upgrade: h2c": [get(["Connection: Upgrade, HTTP2-Settings", "Upgrade: h2c", "HTTP2-Settings: AAMAAABkAAQAAP__"]), "one"],
    "Upgrade: websocket": [get(["Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA=="]), "one"],
    "the HTTP/2 preface": ["PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n\u0000\u0000\u0000\u0004\u0000\u0000\u0000\u0000\u0000", "either"],
    "a TLS greeting": ["\u0016\u0003\u0001\u0002\u0000\u0001\u0000\u0001\u00fc\u0003\u0003", "refuse"],
    "Connection: close": [get(["Connection: close"]) + next, "one"],
    "a body that never comes": [post(["Content-Length: 50"], "{"), "either"],
  },
}

interface Reading { statuses: number[]; closed: boolean; server: boolean }
/** Sends everything at once and listens until the server closes or has been silent for a while. */
function send(port: number, bytes: string): Promise<Reading> {
  return new Promise((done) => {
    const socket = connect(port, "127.0.0.1")
    const [first = "", held] = bytes.split(HELD)
    let text = ""
    let quiet: Timer | undefined
    const finish = (closed: boolean) => {
      clearTimeout(quiet)
      socket.destroy()
      const heads = [...text.matchAll(/HTTP\/1\.[01] (\d{3})/g)]
      done({ statuses: heads.map((m) => Number(m[1])), closed, server: /^server:/im.test(text) })
    }
    const wait = () => {
      clearTimeout(quiet)
      quiet = setTimeout(() => finish(false), 1500)
    }
    socket.on("connect", () => (socket.write(Buffer.from(first, "latin1")), wait()))
    socket.on("data", (chunk) => {
      if (held && text === "" && chunk.toString("latin1").startsWith("HTTP/1.1 100")) socket.write(Buffer.from(held, "latin1"))
      text += chunk.toString("latin1")
      wait()
    })
    socket.on("end", () => finish(true))
    socket.on("close", () => finish(true))
    socket.on("error", () => finish(true))
  })
}
/** One line for what came back. */
const told = (r: Reading) => (r.statuses.length === 0 ? (r.closed ? "closed" : "silence") : `${r.statuses.join(", ")}${r.closed ? ", closed" : ""}`)
/** The request after the odd one was answered too, so the odd one's end was found where the client meant it, or guessed. */
const served = (r: Reading) => r.statuses.filter((s) => s !== 100 && s !== 101)
function verdict(r: Reading, wanted: Wanted) {
  const answers = served(r)
  const refused = answers.length === 0 ? r.closed : answers.length === 1 && [400, 411, 413, 414, 431, 501, 505].includes(answers[0] ?? 0) && r.closed
  if (wanted === "either") return true
  if (wanted === "refuse") return refused || (answers.length === 1 && (answers[0] ?? 0) >= 400 && r.closed)
  return answers.length === (wanted === "one" ? 1 : 2)
}

interface Row { group: string; name: string; wanted: Wanted; rust: string; blood: string; rustFits: boolean; bloodFits: boolean }
const rows: Row[] = []
let alive = false
await inLanes(values.backend, 1, [
  async ([rust, blood]) => {
    const ports = [rust, blood].map((side) => Number(new URL(side.server.url).port)) as [number, number]
    const cases = Object.entries(CASES).flatMap(([group, all]) => Object.entries(all).map(([name, [bytes, wanted]]) => ({ group, name, bytes, wanted })))
    for (let from = 0; from < cases.length; from += 24) {
      const part = cases.slice(from, from + 24)
      const readings = await Promise.all(part.map((c) => Promise.all([send(ports[0], c.bytes), send(ports[1], c.bytes)])))
      part.forEach((c, i) => {
        const [r, b] = readings[i] as [Reading, Reading]
        rows.push({ group: c.group, name: c.name, wanted: c.wanted, rust: told(r), blood: told(b), rustFits: verdict(r, c.wanted), bloodFits: verdict(b, c.wanted) })
      })
    }
    alive = (await Promise.all([rust, blood].map((side) => fetch(`${side.server.url}/api/health`).then((r) => r.ok, () => false)))).every(Boolean)
  },
])
if (values.json) writeFileSync(values.json, `${JSON.stringify({ date: new Date().toISOString(), cases: rows.length, bothAliveAfterwards: alive, rows }, null, 1)}\n`)
for (const r of rows) if (values.verbose || !r.rustFits || !r.bloodFits || r.rust !== r.blood) console.log(`${r.group} · ${r.name} [${r.wanted}]: Rust ${r.rust}${r.rustFits ? "" : " ✗"} | Blood ${r.blood}${r.bloodFits ? "" : " ✗"}`)
console.log(`wire: ${rows.length} cases, ${rows.filter((r) => r.rust === r.blood).length} answered alike; as strict as wanted: Rust ${rows.filter((r) => r.rustFits).length}, Blood ${rows.filter((r) => r.bloodFits).length}; both alive afterwards: ${alive}`)
