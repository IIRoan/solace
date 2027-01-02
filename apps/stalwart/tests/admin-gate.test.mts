/** The public UI uses the Solace authorization result; public JMAP never depends on that result. */
import assert from "node:assert/strict";
import { type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { createSocket } from "node:dgram";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { freePort, HAPROXY, httpRequest, KEY, listen, ProxyV2Upstream, ROOT, startGate, stopGate } from "./gate-helpers.mts";

const CONFIG = join(ROOT, "backend-gate.cfg");
const ADMIN = "__Host-solace-mail-admin";
const OWNER = `${ADMIN}=owner`;
const SLOW_OWNER = `${ADMIN}=slow-owner`;
const ISSUED = `${ADMIN}=issued; Max-Age=3600; Path=/; HttpOnly; Secure; SameSite=Lax`;

const useDns = (port: number) => (config: string) => config.replace("parse-resolv-conf", `nameserver test_dns 127.0.0.1:${port}`);

/** Answers every name with the loopback address of the families it serves. */
async function loopbackDns(t: TestContext, families: number[]) {
  const queries: number[] = [];
  const socket = createSocket("udp4", (packet, peer) => {
    const typeOffset = packet.indexOf(0, 12) + 1;
    const type = packet.readUInt16BE(typeOffset);
    queries.push(type);
    const address = type === 1 ? [127, 0, 0, 1] : [...Array(15).fill(0), 1];
    const answer = families.includes(type) ? [0xc0, 12, 0, type, 0, 1, 0, 0, 0, 10, 0, address.length, ...address] : [];
    const flagsAndCounts = [0x81, 0x80, 0, 1, 0, answer.length ? 1 : 0, 0, 0, 0, 0];
    const question = packet.subarray(12, typeOffset + 4);
    socket.send(Buffer.from([...packet.subarray(0, 2), ...flagsAndCounts, ...question, ...answer]), peer.port, peer.address);
  });
  t.after(() => socket.close());
  socket.bind(0, "127.0.0.1");
  await once(socket, "listening");
  return { port: socket.address().port, queries };
}

describe("SolaceAdminGateTests", { skip: HAPROXY ? false : "set HAPROXY_TEST_BINARY" }, () => {
  const upstream = new ProxyV2Upstream();
  const authorizerRequests: { path?: string; headers: http.IncomingHttpHeaders }[] = [];
  const slowRequests = new EventEmitter();
  const handoffs = new Set<string>();
  const authorize: http.RequestListener = async (request, response) => {
    const { cookie = "", "x-solace-admin-gate": gateKey, "x-solace-admin-handoff": handoff } = request.headers;
    authorizerRequests.push({ path: request.url, headers: request.headers });
    if (/mail-admin=(timeout|slow-owner)/.test(cookie)) {
      slowRequests.emit("started");
      await sleep(3000);
    }
    let code = /mail-admin=(slow-)?owner/.test(cookie) ? 204 : 404;
    const refusals = { expired: 401, forbidden: 403, unavailable: 503, redirect: 302, ok200: 200 };
    for (const [value, status] of Object.entries(refusals)) {
      if (cookie.includes(`mail-admin=${value}`)) code = status;
    }
    if (handoff) code = handoffs.delete(String(handoff)) ? 204 : 401;
    if (gateKey !== KEY) code = 404;
    if (handoff && code === 204) response.setHeader("Set-Cookie", ISSUED);
    response.writeHead(code).end();
  };
  const authorizer = http.createServer(authorize);
  const directory = mkdtempSync(join(tmpdir(), "solace-admin-session-"));
  let authorizerPort: number;
  let publicPort: number;
  let env: NodeJS.ProcessEnv;
  let gate: ChildProcess;

  before(async () => {
    authorizerPort = await listen(authorizer);
    publicPort = await freePort();
    env = {
      STALWART_GATE_PORT: String(await freePort()),
      STALWART_PUBLIC_PORT: String(publicPort),
      STALWART_GATE_LUA_PATH: join(ROOT, "admin-gate.lua"),
      STALWART_HTTP_PORT: String(await listen(upstream.server)),
      STALWART_GATE_KEY_SHA256: createHash("sha256").update(KEY).digest("hex"),
      STALWART_ADMIN_GATE_KEY: KEY,
      SOLACE_ADMIN_LOGIN_URL: "https://app.solace.test/login",
      SOLACE_ADMIN_AUTH_URL: `http://127.0.0.1:${authorizerPort}/api/internal/stalwart/admin-access`,
    };
    gate = await startGate(CONFIG, env, publicPort);
  });

  after(async () => {
    await stopGate(gate);
    authorizer.close();
    upstream.server.close();
    rmSync(directory, { recursive: true });
  });

  /** Starts a second gate with changed settings on its own ports, for one test. */
  async function customGate(t: TestContext, overrides: NodeJS.ProcessEnv, editConfig = (config: string) => config) {
    const port = await freePort();
    const config = join(directory, `gate-${port}.cfg`);
    writeFileSync(config, editConfig(readFileSync(CONFIG, "utf8")));
    const ports = { STALWART_GATE_PORT: String(await freePort()), STALWART_PUBLIC_PORT: String(port) };
    const custom = await startGate(config, { ...env, ...overrides, ...ports }, port);
    t.after(() => stopGate(custom));
    return port;
  }

  function request(path: string, cookie = "", extraHeaders: http.OutgoingHttpHeaders = {}, port = publicPort) {
    const headers = { "X-Real-IP": "203.0.113.11", ...(cookie && { Cookie: cookie }), ...extraHeaders };
    const present = Object.entries(headers).filter(([, value]) => value !== undefined);
    return httpRequest({ port, path, headers: Object.fromEntries(present) });
  }

  it("an entry without a live admin cookie goes to Solace without contacting Stalwart", async () => {
    const seen = upstream.requests.length;
    for (const cookie of ["", `${ADMIN}=expired`]) {
      const { status, headers } = await request("/admin/", cookie);
      assert.equal(status, 302);
      assert.equal(headers.location, "https://app.solace.test/admin");
      assert.equal(headers["cache-control"], "no-store");
    }
    assert.equal(upstream.requests.length, seen);
  });

  it("a hand-off is traded once for the admin cookie and never reaches Stalwart", async () => {
    const seen = upstream.requests.length;
    handoffs.add("one-time_token");
    const { status, headers } = await request("/admin/?handoff=one-time_token", `${ADMIN}=other`);
    assert.equal(status, 302);
    assert.equal(headers.location, "/admin/");
    assert.deepEqual(headers["set-cookie"], [ISSUED]);
    assert.equal(headers["cache-control"], "no-store");
    const authorized = authorizerRequests.at(-1);
    assert.equal(authorized?.headers["x-solace-admin-handoff"], "one-time_token");
    assert.equal(authorized?.headers.cookie, undefined);

    const replayed = await request("/admin/?handoff=one-time_token");
    assert.equal(replayed.status, 404);
    assert.equal(replayed.headers["set-cookie"], undefined);
    assert.equal(upstream.requests.length, seen);
  });

  it("a hand-off counts only well formed, in the address and at the entry", async () => {
    const seen = authorizerRequests.length;
    handoffs.add("unused");
    for (const value of ["", "a%0d%0ab", "a.b", "a".repeat(129)]) {
      assert.equal((await request(`/admin/?handoff=${value}`, OWNER)).status, 404, value);
    }
    assert.equal(authorizerRequests.length, seen);
    assert.equal((await request("/login?handoff=unused")).status, 404);
    assert.equal((await request("/login", "", { "X-Solace-Admin-Handoff": "unused" })).status, 404);
    assert.equal(authorizerRequests.length, seen);
    assert.ok(handoffs.has("unused"));
  });

  it("the Solace session cookie opens nothing here and is not sent on", async () => {
    const seen = authorizerRequests.length;
    assert.equal((await request("/login", "__Secure-better-auth.session_token=owner")).status, 404);
    assert.equal(authorizerRequests.length, seen);
  });

  it("only exact authorization success grants UI access", async () => {
    for (const value of ["other", "expired", "forbidden", "unavailable", "redirect", "ok200", "timeout"]) {
      assert.equal((await request("/login", `${ADMIN}=${value}`)).status, 404, value);
    }
    assert.equal((await request("/login", OWNER)).status, 200);
  });

  it("authorization deadline refuses a late success", async () => {
    const seen = upstream.requests.length;
    const start = performance.now();
    assert.equal((await request("/login", SLOW_OWNER)).status, 404);
    assert.ok(performance.now() - start < 1800);
    assert.equal(upstream.requests.length, seen);
  });

  it("public JMAP is responsive during slow admin authorization", async () => {
    const started = once(slowRequests, "started", { signal: AbortSignal.timeout(2000) });
    const slowRequest = request("/login", SLOW_OWNER);
    await started;
    const start = performance.now();
    assert.equal((await request("/jmap/session")).status, 200);
    assert.ok(performance.now() - start < 800);
    await slowRequest;
  });

  it("HTTP timeout does not depend on the Lua execution budget", async (t) => {
    const port = await customGate(t, {}, (config) => config.replace("tune.lua.session-timeout 1s", "tune.lua.session-timeout 10s"));
    const start = performance.now();
    assert.equal((await request("/login", SLOW_OWNER, {}, port)).status, 404);
    assert.ok(performance.now() - start < 1800);
  });

  it("operator IP and client headers do not bypass Solace auth", async () => {
    for (const headers of [
      { "X-Real-IP": "203.0.113.11" },
      { "X-Forwarded-For": "203.0.113.11" },
      { "X-Solace-Admin": "allowed", "X-Solace-Gate": KEY },
    ]) {
      assert.equal((await request("/login", "", headers)).status, 404);
    }
  });

  it("duplicate admin cookie is refused", async () => {
    assert.equal((await request("/login", `${OWNER}; ${ADMIN}=other`)).status, 404);
  });

  it("admin UI requires a valid client address but no operator network", async () => {
    const seen = authorizerRequests.length;
    for (const value of [undefined, "", "invalid"]) {
      assert.equal((await request("/login", OWNER, { "X-Real-IP": value })).status, 404, String(value));
    }
    assert.equal(authorizerRequests.length, seen);
    for (const value of ["198.51.100.1", "203.0.113.11", "2001:db8:1::7"]) {
      assert.equal((await request("/login", OWNER, { "X-Real-IP": value })).status, 200, value);
      assert.equal(upstream.requests.at(-1)?.source, value);
      assert.equal(authorizerRequests.at(-1)?.headers["x-real-ip"], value);
    }
  });

  it("private authorizer hostname uses the configured DNS resolver", async (t) => {
    const ipv6Authorizer = http.createServer(authorize);
    t.after(() => ipv6Authorizer.close());
    // Some private networks resolve their names to IPv6 only.
    for (const { families, port, query } of [
      { families: [1, 28], port: authorizerPort, query: 1 },
      { families: [28], port: await listen(ipv6Authorizer, 0, "::1"), query: 28 },
    ]) {
      const dns = await loopbackDns(t, families);
      const gatePort = await customGate(
        t,
        { SOLACE_ADMIN_AUTH_URL: `http://solace-api.solace.internal:${port}/api/internal/stalwart/admin-access` },
        useDns(dns.port),
      );
      assert.equal((await request("/admin/", OWNER, {}, gatePort)).status, 200);
      assert.ok(dns.queries.includes(query));
    }
  });

  it("application cookies and Stalwart credentials stay separate", async () => {
    const cookie =
      `${OWNER}; solace-passkey-step-up=verified; __Secure-better-auth.session_token=private; ` +
      "__Secure-better-auth.session_data=private; solace_enc_pw=encrypted; stalwart-login=preserved";
    const { status, headers } = await request("/login", cookie, { Authorization: "Bearer stalwart-token" });
    assert.equal(status, 200);
    const authorized = authorizerRequests.at(-1);
    assert.equal(authorized?.path, "/api/internal/stalwart/admin-access");
    assert.equal(authorized?.headers.cookie, OWNER);
    assert.equal(authorized?.headers.authorization, undefined);
    assert.equal(authorized?.headers["x-solace-admin-gate"], KEY);
    const forwarded = upstream.requests.at(-1)?.headers;
    assert.equal(forwarded?.cookie, "stalwart-login=preserved");
    assert.equal(forwarded?.authorization, "Bearer stalwart-token");
    assert.equal(headers["set-cookie"], undefined);
  });

  it("public JMAP survives admin auth failure and strips app cookies", async () => {
    const seen = authorizerRequests.length;
    assert.equal((await request("/jmap/session", `${ADMIN}=unavailable`)).status, 200);
    assert.equal(authorizerRequests.length, seen);
    assert.equal(upstream.requests.at(-1)?.headers.cookie, undefined);
  });

  it("Stalwart cannot replace application cookies", async () => {
    upstream.responseHeaders = [
      ["Set-Cookie", "__Secure-better-auth.session_token =forged; Domain=solace.onl"],
      ["Set-Cookie", "solace-passkey-step-up=forged; Domain=solace.onl"],
      ["Set-Cookie", `${ADMIN}=forged; Path=/; Secure`],
      ["Set-Cookie", "solace_enc_pw=forged; Domain=solace.onl"],
      ["Set-Cookie", "stalwart-login=preserved; Secure"],
    ];
    try {
      const { status, headers } = await request("/jmap/session");
      assert.equal(status, 200);
      assert.deepEqual(headers["set-cookie"], ["stalwart-login=preserved; Secure"]);
    } finally {
      upstream.responseHeaders = [];
    }
  });

  it("invalid auth origin fails closed", async (t) => {
    const seen = authorizerRequests.length;
    const dns = await loopbackDns(t, [1]);
    const port = await customGate(
      t,
      { SOLACE_ADMIN_AUTH_URL: `http://attacker.invalid:${authorizerPort}/api/internal/stalwart/admin-access` },
      useDns(dns.port),
    );
    assert.equal((await request("/login", OWNER, {}, port)).status, 404);
    assert.equal(authorizerRequests.length, seen);
  });

  it("missing gateway key or unsafe login target never calls the API", async (t) => {
    const seen = authorizerRequests.length;
    for (const overrides of [
      { STALWART_ADMIN_GATE_KEY: "" },
      { SOLACE_ADMIN_LOGIN_URL: "javascript:alert(1)" },
      { SOLACE_ADMIN_LOGIN_URL: "https://user:secret@app.solace.test/login" },
    ]) {
      const port = await customGate(t, overrides);
      assert.equal((await request("/admin/", OWNER, {}, port)).status, 404);
      assert.equal(authorizerRequests.length, seen);
    }
  });
});
