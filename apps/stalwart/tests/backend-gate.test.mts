/** Optional loopback test of backend-gate.cfg with a real HAProxy; set HAPROXY_TEST_BINARY to run it. */
import assert from "node:assert/strict";
import { type ChildProcess, execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, before, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

import {
  canConnect,
  freePort,
  HAPROXY,
  httpRequest,
  KEY,
  listen,
  PROXY_V2_COMMAND,
  ProxyV2Upstream,
  readExact,
  readProxySource,
  ROOT,
  serve,
  startGate,
  stopGate,
} from "./gate-helpers.mts";

const GATE_FIXTURE = process.env.SOLACE_GATE_CONFIG_DIR;
const DEPLOYED_ONLY = { skip: GATE_FIXTURE ? false : "requires the deployed Zeabur gateway configuration" };
const PUBLIC_IP_HEADER = GATE_FIXTURE ? "CF-Connecting-IP" : "X-Real-IP";
const CLIENT_IP = "192.0.2.123";
const PROXY_HEADER = Buffer.concat([PROXY_V2_COMMAND, Buffer.from("11000cc000027bc0000219bf680019", "hex")]);

async function proxiedConnection(port: number): Promise<net.Socket> {
  const socket = net.connect(port, "127.0.0.1");
  await once(socket, "connect");
  socket.write(PROXY_HEADER);
  return socket;
}

describe("BackendGateTests", { skip: HAPROXY ? false : "set HAPROXY_TEST_BINARY for the gate test", timeout: 120_000 }, () => {
  const upstream = new ProxyV2Upstream();
  let gatePort: number;
  let publicPort: number;
  let gate: ChildProcess;

  before(async () => {
    gatePort = await freePort();
    publicPort = await freePort();
    const env = {
      SOLACE_ADMIN_AUTH_URL: "",
      STALWART_GATE_PORT: String(gatePort),
      STALWART_GATE_LUA_PATH: join(GATE_FIXTURE ?? ROOT, "admin-gate.lua"),
      STALWART_PUBLIC_PORT: String(publicPort),
      STALWART_HTTP_PORT: String(await listen(upstream.server)),
      STALWART_GATE_KEY_SHA256: createHash("sha256").update(KEY).digest("hex"),
      STALWART_DATABASE_CA_PATH: "/etc/mail-database-ca/ca.crt",
    };
    const config = GATE_FIXTURE ? join(GATE_FIXTURE, "haproxy.cfg") : join(ROOT, "backend-gate.cfg");
    gate = await startGate(config, env, gatePort);
  });

  after(async () => {
    await stopGate(gate);
    upstream.server.close();
  });

  type Options = { method?: string; key?: string; headers?: http.OutgoingHttpHeaders; port?: number };

  async function request(path: string, { method, key = KEY, headers, port = gatePort }: Options = {}) {
    const response = await httpRequest({ port, path, method, headers: { ...headers, ...(key && { "X-Solace-Gate": key }) } });
    return response.status;
  }

  it("rejects missing or wrong key", async () => {
    assert.equal(await request("/jmap/session", { key: "" }), 404);
    assert.equal(await request("/jmap/session", { key: "wrong" }), 404);
  });

  it("allows only backend paths", async () => {
    for (const path of ["/admin", "/login", "/account", "/oauth/x", "/api/principal", "/"]) {
      assert.equal(await request(path), 404, path);
    }
    assert.equal(await request("/api/auth"), 404);
    assert.equal(await request("/api/auth", { method: "POST" }), 200);
    assert.equal(await request("/auth/token", { method: "POST" }), 200);
    assert.equal(await request("/jmap/download/a/b/c"), 200);
  });

  it("forwards real IP, rewrites discovery, and strips key", async () => {
    assert.equal(await request("/.well-known/jmap", { headers: { "X-Real-IP": "203.0.113.7" } }), 200);
    const forwarded = upstream.requests.at(-1);
    assert.equal(forwarded?.path, "/jmap/session");
    assert.equal(forwarded?.source, "203.0.113.7");
    assert.equal(forwarded?.headers["x-solace-gate"], undefined);
  });

  it("public JMAP works without private key or VPS", async () => {
    for (const path of [
      "/jmap/session",
      "/jmap/",
      "/jmap/download/a/b/name.txt",
      "/jmap/upload/a/",
      "/jmap/eventsource",
      "/.well-known/jmap",
      "/.well-known/mta-sts.txt",
      "/api/discover",
      "/metrics/prometheus",
      "/mail/config-v1.1.xml",
      "/autodiscover/autodiscover.xml",
      "/autodiscover/autodiscover.json",
      // Stalwart's login page fetches its texts with `credentials: 'omit'`, so no Solace cookie reaches the admin check.
      "/ui-l10n-0123456789ab-en-US.json",
    ]) {
      assert.equal(await request(path, { key: "", port: publicPort }), 200, path);
    }
  });

  it("public gateway blocks management and normalization bypasses", async () => {
    const seen = upstream.requests.length;
    for (const path of [
      "/",
      "/admin",
      "/admin/oauth/callback",
      "/login",
      "/account",
      "/oauth/authorize",
      "/api/principal",
      "/api/auth",
      "/auth/code",
      "/auth/token",
      "/auth/register",
      "/device",
      "/logo",
      "/healthz/ready",
      "/ui-0123456789ab.js",
      "/ui-l10n-0123456789ab-en-US.json/admin",
      "/ui-l10n-../admin.json",
      "/ui-l10n-%2e%2e%2fadmin.json",
      "/jmap/../admin",
      "/jmap/%2e%2e/admin",
      "/jmap/%2e%2e%2fadmin",
      "/auth/../../admin",
      "//admin",
      "/api/auth/../principal",
      "/metrics/prometheus/../admin",
    ]) {
      assert.equal(await request(path, { port: publicPort }), 404, path);
      assert.equal(upstream.requests.length, seen, path);
    }
  });

  it("public gateway forwards auth and client IP without gate key", async () => {
    const headers = { [PUBLIC_IP_HEADER]: "203.0.113.9", Authorization: "Bearer mailbox-test-token" };
    assert.equal(await request("/jmap/", { method: "POST", headers, port: publicPort }), 200);
    const forwarded = upstream.requests.at(-1);
    assert.equal(forwarded?.source, "203.0.113.9");
    assert.equal(forwarded?.headers.authorization, "Bearer mailbox-test-token");
    assert.equal(forwarded?.headers["x-solace-gate"], undefined);
    assert.equal(await request("/jmap/session", { key: "" }), 404);
  });

  it("public gateway accepts only bearer tokens for mail and discovery", async () => {
    const login = Buffer.from("ada@solace.test:derived-password").toString("base64");
    const refused = [
      `Basic ${login}`,
      `basic ${login}`,
      `BASIC   ${login}`,
      `  Basic ${login}`,
      `Basic\t${login}`,
      `Digest username="ada@solace.test"`,
      login,
      "Bearer",
      "Bearertoken",
      "",
      ["Bearer mailbox-test-token", `Basic ${login}`],
      [`Basic ${login}`, "Bearer mailbox-test-token"],
      ["Bearer mailbox-test-token", "Bearer other-token"],
      `Bearer ${login}`,
      `BEARER   ${login}`,
      `Bearer \t${login}`,
      `Bearer ${Buffer.from("operator:password").toString("base64")}`,
    ];
    const seen = upstream.requests.length;
    for (const Authorization of refused) {
      for (const path of ["/jmap", "/jmap/", "/jmap/session?x=1", "/jmap/ws", "/.well-known/jmap", "/api/discover/ada@solace.test"]) {
        const { status, headers } = await httpRequest({ port: publicPort, path, headers: { Authorization } });
        assert.equal(status, 401, `${path} ${Authorization}`);
        assert.equal(headers["www-authenticate"], undefined);
      }
    }
    assert.equal(upstream.requests.length, seen);
    const binaryToken = `Bearer ${Buffer.from([0x61, 0xff, 0x3a, 0x9c, 0x41, 0x3a, 0x80, 0x62]).toString("base64")}`;
    for (const Authorization of ["Bearer mailbox-test-token", "bearer mailbox-test-token", "BEARER   mailbox-test-token", binaryToken, undefined]) {
      const headers = Authorization ? { Authorization } : {};
      assert.equal(await request("/jmap/session", { key: "", headers, port: publicPort }), 200, Authorization);
      assert.equal(upstream.requests.at(-1)?.headers.authorization, Authorization);
    }
  });

  it("metrics and the private gate keep password sign-in", async () => {
    const headers = { Authorization: `Basic ${Buffer.from("metrics:test-password").toString("base64")}` };
    assert.equal(await request("/metrics/prometheus", { key: "", headers, port: publicPort }), 200);
    assert.equal(upstream.requests.at(-1)?.headers.authorization, headers.Authorization);
    assert.equal(await request("/metrics/prometheus/", { key: "", headers, port: publicPort }), 404);
    assert.equal(await request("/jmap/session", { headers }), 200);
    assert.equal(upstream.requests.at(-1)?.headers.authorization, headers.Authorization);
  });

  it("the private gate refuses a password sent as a token", async () => {
    const login = Buffer.from("ada@solace.test:derived-password").toString("base64");
    const seen = upstream.requests.length;
    for (const Authorization of [`Bearer ${login}`, `bearer   ${login}`, `Bearer\t${login}`, `Bearer\tx ${login}`, `Bearer\tBasic ${login}`]) {
      assert.equal(await request("/jmap/session", { headers: { Authorization } }), 401, Authorization);
    }
    assert.equal(upstream.requests.length, seen);
    assert.equal(await request("/jmap/session", { headers: { Authorization: "Bearer mailbox-test-token" } }), 200);
  });

  it("a token full of colons costs no more than any other", async () => {
    const fastest = async (filler: string, port: number) => {
      const headers = { Authorization: `Bearer ${Buffer.from(`${filler.repeat(9_000)}\x01`).toString("base64")}` };
      const times: number[] = [];
      for (let i = 0; i < 15; i += 1) {
        const started = performance.now();
        assert.equal(await request("/jmap/session", { headers, port }), 200);
        times.push(performance.now() - started);
      }
      return Math.min(...times);
    };
    for (const port of [publicPort, gatePort]) {
      const plain = await fastest("a", port);
      const hostile = await fastest(":", port);
      assert.ok(hostile < plain * 4, `${hostile} ms against ${plain} ms`);
    }
  });

  it("public gateway preserves IPv6 client addresses", async () => {
    assert.equal(await request("/jmap/session", { headers: { [PUBLIC_IP_HEADER]: "2001:db8::9" }, port: publicPort }), 200);
    assert.equal(upstream.requests.at(-1)?.source, "2001:db8::9");
  });

  it("direct public port uses Traefik client IP", DEPLOYED_ONLY, async () => {
    for (const clientIp of ["203.0.113.17", "2001:db8::17"]) {
      const headers = { "X-Forwarded-For": clientIp, "CF-Connecting-IP": "192.0.2.42", "X-Real-IP": "192.0.2.43" };
      assert.equal(await request("/jmap/session", { key: "", headers, port: 8085 }), 200);
      const forwarded = upstream.requests.at(-1);
      assert.equal(forwarded?.source, clientIp);
      assert.equal(forwarded?.headers["cf-connecting-ip"], undefined);
    }
  });

  it("tunnel public port keeps Cloudflare client IP", DEPLOYED_ONLY, async () => {
    const headers = { "X-Forwarded-For": "192.0.2.44", "CF-Connecting-IP": "203.0.113.18" };
    assert.equal(await request("/jmap/session", { key: "", headers, port: publicPort }), 200);
    assert.equal(upstream.requests.at(-1)?.source, "203.0.113.18");
  });

  it("private tunnel listener preserves client IP", DEPLOYED_ONLY, async () => {
    const headers = { "X-Forwarded-For": "192.0.2.44", "CF-Connecting-IP": "203.0.113.18", "X-Solace-Tunnel": "1" };
    assert.equal(await request("/jmap/session", { key: "", headers, port: 8085 }), 200);
    const forwarded = upstream.requests.at(-1);
    assert.equal(forwarded?.source, "203.0.113.18");
    assert.equal(forwarded?.headers["x-solace-tunnel"], undefined);
  });

  it("unconfigured session gate denies direct Stalwart login", async () => {
    const seen = upstream.requests.length;
    for (const headers of [
      {},
      { "X-Real-IP": "203.0.113.11" },
      { "X-Real-IP": "2001:db8:1::9" },
      { "X-Real-IP": "invalid" },
      { "X-Forwarded-For": "203.0.113.11" },
    ]) {
      for (const path of ["/login", "/admin", "/account", "/api/auth", "/auth/token"]) {
        assert.equal(await request(path, { key: "", headers, port: publicPort }), 404, path);
        assert.equal(upstream.requests.length, seen, path);
      }
    }
  });

  it("SMTP forwards one proxy header with the sender address", DEPLOYED_ONLY, async (t) => {
    const listener = net.createServer();
    t.after(() => listener.close());
    await listen(listener, 25);
    const edge = await proxiedConnection(22525);
    edge.write("EHLO test.example\r\n");
    const [connection]: net.Socket[] = await once(listener, "connection");
    assert.equal(await readProxySource(connection), CLIENT_IP);
    assert.equal(String(await readExact(connection, 19)), "EHLO test.example\r\n");
    connection.destroy();
    edge.destroy();
  });

  it("Zeabur rollout checks both protocols and drains MX health", DEPLOYED_ONLY, async (t) => {
    const waitForStatus = async (expected: number) => {
      const deadline = Date.now() + 9000;
      while ((await httpRequest({ port: 8084, path: "/readyz" })).status !== expected) {
        assert.ok(Date.now() < deadline, `rollout readiness never reached ${expected}`);
        await sleep(200);
      }
    };

    await waitForStatus(503);
    let starttls = false;
    const smtpUpstream = serve(async (socket) => {
      await readProxySource(socket);
      socket.write("220 fixture ESMTP\r\n");
      for await (const line of createInterface(socket)) {
        if (line.startsWith("EHLO ")) socket.write(`250-fixture\r\n${starttls ? "250-STARTTLS\r\n" : ""}250 HELP\r\n`);
        if (line === "QUIT") socket.end("221 closing\r\n");
      }
    });
    t.after(() => smtpUpstream.close());
    await listen(smtpUpstream, 25);
    await waitForStatus(503);
    starttls = true;
    await waitForStatus(200);
    starttls = false;
    await waitForStatus(503);
    starttls = true;
    await waitForStatus(200);
    upstream.rolloutStatus = 503;
    await waitForStatus(503);
    upstream.rolloutStatus = 200;
    await waitForStatus(200);

    const health = await proxiedConnection(18080);
    health.write("GET /jmap/session HTTP/1.1\r\nHost: mail.solace.onl\r\n\r\n");
    const [response] = await once(createInterface(health), "line");
    assert.match(response, /^HTTP\/1\.1 200 /);
    health.destroy();

    const smtp = await proxiedConnection(22525);
    const replies = createInterface(smtp)[Symbol.asyncIterator]();
    assert.match((await replies.next()).value, /^220 /);
    const fixture = GATE_FIXTURE ?? "";
    const { drainCommand, sleepSeconds }: { drainCommand: string[]; sleepSeconds: number } =
      JSON.parse(readFileSync(join(fixture, "drain-command.json"), "utf8"));
    const [command, ...args] = drainCommand;
    const drainStarted = performance.now();
    const drain = await promisify(execFile)(command, args);
    assert.equal(drain.stdout.trim(), "");
    assert.equal(await canConnect(18080), false);
    assert.equal(await canConnect(8084), false);
    const remaining = sleepSeconds * 1000 - (performance.now() - drainStarted);
    assert.ok(remaining >= 18_000, "Stalwart must stay available for MX failover");
    await sleep(remaining);
    smtp.write("EHLO fixture.example\r\n");
    assert.equal((await replies.next()).value, "250-fixture");
    assert.equal((await replies.next()).value, "250-STARTTLS");
    smtp.destroy();
    assert.equal(await request("/jmap/session", { key: "", port: publicPort }), 200);
  });
});
