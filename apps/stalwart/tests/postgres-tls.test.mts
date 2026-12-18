/** The production database hop requires authenticated TLS even when the upstream refuses encryption. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import tls from "node:tls";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

import { freePort, HAPROXY, listen, ROOT, startGate, stopGate } from "./gate-helpers.mts";

const CONFIG = readFileSync(
  process.env.SOLACE_GATE_CONFIG_DIR
    ? join(process.env.SOLACE_GATE_CONFIG_DIR, "haproxy.cfg")
    : join(ROOT, "../../.zeabur/solace-mail/gateway/base/haproxy.cfg"),
  "utf8",
);
const DATABASE = CONFIG.slice(CONFIG.indexOf("listen ft_mail_database\n"));
const UPSTREAM = "mail-database-rw.solace-mail.svc.cluster.local:5432";

it("keeps database plaintext on loopback and authenticates the primary service over TLS 1.3", () => {
  assert.match(DATABASE, /bind 127\.0\.0\.1:15432/);
  assert.match(DATABASE, /mode tcp/);
  assert.match(DATABASE, /server postgres mail-database-rw\.solace-mail\.svc\.cluster\.local:5432/);
  for (const option of [
    "ssl",
    "ssl-min-ver TLSv1.3",
    "curves X25519MLKEM768:X25519:prime256v1",
    "alpn postgresql",
    "verify required",
    "verifyhost mail-database-rw",
    "sni str(mail-database-rw)",
    'ca-file "${STALWART_DATABASE_CA_PATH}"',
    "resolvers default init-addr libc,none",
    "check no-check-ssl inter 2s fall 2 rise 1 on-marked-down shutdown-sessions",
    "srvtcpka-idle 10s",
  ]) {
    assert.ok(DATABASE.includes(option), option);
  }
  assert.doesNotMatch(DATABASE, /verify none|\bbackup\b|(?<!no-)check-ssl/);
});

describe("PostgreSQL TLS gateway", { skip: HAPROXY ? false : "set HAPROXY_TEST_BINARY", timeout: 30_000 }, () => {
  let directory: string;
  let key: Buffer;
  let cert: Buffer;
  let wrongHost: Buffer;
  let rotatedCert: Buffer;

  before(() => {
    directory = mkdtempSync(join(tmpdir(), "solace-postgres-tls-"));
    const openssl = (args: string[]) => execFileSync("openssl", args, { cwd: directory, stdio: "ignore" });
    openssl([
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-noenc",
      "-subj",
      "/CN=disposable-ca",
      "-days",
      "1",
      "-keyout",
      "ca.key",
      "-out",
      "ca.crt",
    ]);
    openssl([
      "req",
      "-new",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-noenc",
      "-subj",
      "/CN=mail-database-rw",
      "-keyout",
      "server.key",
      "-out",
      "server.csr",
    ]);
    for (const hostname of ["mail-database-rw", "wrong.invalid"]) {
      openssl(["req", "-new", "-key", "server.key", "-subj", `/CN=${hostname}`, "-out", "server.csr"]);
      writeFileSync(join(directory, "extensions"), `subjectAltName=DNS:${hostname}\nextendedKeyUsage=serverAuth\n`);
      openssl([
        "x509",
        "-req",
        "-in",
        "server.csr",
        "-CA",
        "ca.crt",
        "-CAkey",
        "ca.key",
        "-CAcreateserial",
        "-days",
        "1",
        "-extfile",
        "extensions",
        "-out",
        `${hostname}.crt`,
      ]);
    }
    openssl([
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-noenc",
      "-subj",
      "/CN=other-disposable-ca",
      "-days",
      "1",
      "-keyout",
      "other.key",
      "-out",
      "other.crt",
    ]);
    openssl(["req", "-new", "-key", "server.key", "-subj", "/CN=mail-database-rw", "-out", "rotated.csr"]);
    writeFileSync(join(directory, "rotated.ext"), "subjectAltName=DNS:mail-database-rw\nextendedKeyUsage=serverAuth\n");
    openssl(["x509", "-req", "-in", "rotated.csr", "-CA", "other.crt", "-CAkey", "other.key", "-CAcreateserial", "-days", "1", "-extfile", "rotated.ext", "-out", "rotated.crt"]);
    rotatedCert = readFileSync(join(directory, "rotated.crt"));
    key = readFileSync(join(directory, "server.key"));
    cert = readFileSync(join(directory, "mail-database-rw.crt"));
    wrongHost = readFileSync(join(directory, "wrong.invalid.crt"));
  });

  after(() => rmSync(directory, { recursive: true, force: true }));

  for (const scenario of ["valid", "wrong CA", "wrong hostname", "plaintext", "TLS 1.2"] as const) {
    it(scenario, async (t) => {
      const observed: string[] = [];
      const protocol: string[] = [];
      const receive = (socket: net.Socket) => {
        socket.on("error", () => {});
        socket.on("data", (data) => {
          observed.push(data.toString());
          socket.end(data);
        });
      };
      const upstream =
        scenario === "plaintext"
          ? net.createServer(receive)
          : tls.createServer(
              {
                key,
                cert: scenario === "wrong hostname" ? wrongHost : cert,
                minVersion: "TLSv1.2",
                maxVersion: scenario === "TLS 1.2" ? "TLSv1.2" : "TLSv1.3",
                ALPNProtocols: ["postgresql"],
              },
              (socket) => {
                socket.once("data", () => protocol.push(`${socket.getProtocol()}/${socket.alpnProtocol}`));
                receive(socket);
              },
            );
      t.after(() => upstream.close());
      const upstreamPort = await listen(upstream);
      const port = await freePort();
      const config = join(directory, "haproxy.cfg");
      const source = DATABASE.replace("127.0.0.1:15432", `127.0.0.1:${port}`).replace(
        UPSTREAM,
        `127.0.0.1:${upstreamPort}`,
      );
      writeFileSync(
        config,
        `global\n    nbthread 1\ndefaults\n    timeout connect 1s\n    timeout client 2s\n    timeout server 2s\nresolvers default\n    nameserver unused 127.0.0.1:53\n${source}`,
      );
      const gate = await startGate(
        config,
        {
          STALWART_DATABASE_CA_PATH: join(directory, scenario === "wrong CA" ? "other.crt" : "ca.crt"),
        },
        port,
      );
      t.after(() => stopGate(gate));
      if (scenario === "valid") {
        const handshake = once(upstream, "secureConnection");
        const readiness = net.connect(port, "127.0.0.1");
        await handshake;
        readiness.destroy();
      }
      const socket = net.connect(port, "127.0.0.1");
      const data: Buffer[] = [];
      socket.on("error", () => {});
      socket.on("data", (chunk) => data.push(chunk));
      let timedOut = false;
      socket.setTimeout(4000, () => {
        timedOut = true;
        socket.destroy();
      });
      socket.write("synthetic-database-probe");
      await once(socket, "close");
      assert.equal(timedOut, false);
      if (scenario === "valid") {
        assert.equal(Buffer.concat(data).toString(), "synthetic-database-probe");
        assert.deepEqual(protocol, ["TLSv1.3/postgresql"]);
      } else {
        assert.equal(Buffer.concat(data).length, 0);
        assert.ok(!observed.some((value) => value.includes("synthetic-database-probe")));
      }
    });
  }

  it("reloads projected CA trust while existing connections and the gateway stay running", async (t) => {
    const sourcePath = process.env.SOLACE_GATE_CONFIG_DIR
      ? join(process.env.SOLACE_GATE_CONFIG_DIR, "database-ca.mts")
      : join(ROOT, "../../.zeabur/solace-mail/gateway/base/database-ca.mts");
    const { watchDatabaseCa }: typeof import("../../../.zeabur/solace-mail/gateway/base/database-ca.mts") = await import(pathToFileURL(sourcePath).href);
    const volume = join(directory, "projected");
    for (const generation of ["first", "second", "invalid"]) mkdirSync(join(volume, generation), { recursive: true });
    writeFileSync(join(volume, "first/ca.crt"), readFileSync(join(directory, "ca.crt")));
    writeFileSync(join(volume, "second/ca.crt"), readFileSync(join(directory, "other.crt")));
    writeFileSync(join(volume, "invalid/ca.crt"), "invalid");
    symlinkSync("first", join(volume, "..data"));
    symlinkSync("..data/ca.crt", join(volume, "ca.crt"));
    const caPath = join(volume, "ca.crt");
    const socketPath = join(directory, "master.sock");
    const upstream = tls.createServer({ key, cert, ALPNProtocols: ["postgresql"] }, (socket) => {
      socket.on("error", () => {});
      socket.on("data", (data) => socket.write(data));
    });
    t.after(() => upstream.close());
    const upstreamPort = await listen(upstream);
    const port = await freePort();
    const config = join(directory, "reload.cfg");
    writeFileSync(config, `global\n    nbthread 1\n    stats socket ${socketPath}.worker level admin\ndefaults\n    timeout connect 1s\n    timeout client 2s\n    timeout server 2s\nresolvers default\n    nameserver unused 127.0.0.1:53\n${DATABASE.replace("127.0.0.1:15432", `127.0.0.1:${port}`).replace(UPSTREAM, `127.0.0.1:${upstreamPort}`)}`);
    const gate = await startGate(config, { STALWART_DATABASE_CA_PATH: caPath }, port, ["-W", "-S", `${socketPath},mode,600,level,admin`]);
    t.after(() => stopGate(gate));
    const health = await freePort();
    const watcher = await watchDatabaseCa(caPath, socketPath, health);
    t.after(watcher.stop);
    const waitReady = async (status: number, generation?: string) => {
      const digest = generation ? createHash("sha256").update(readFileSync(join(volume, generation, "ca.crt"))).digest("hex") : undefined;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const response = await fetch(`http://127.0.0.1:${health}/readyz`);
        await response.body?.cancel();
        if (response.status === status && (!digest || response.headers.get("etag") === `"${digest}"`)) return;
        await delay(50);
      }
      assert.fail(`CA watcher did not reach ${status}`);
    };
    const probe = async () => {
      const client = net.connect(port, "127.0.0.1");
      client.setTimeout(3000, () => client.destroy());
      client.on("error", () => {});
      const chunks: Buffer[] = [];
      client.on("data", (data) => { chunks.push(data); client.destroy(); });
      client.write("synthetic-rotation-probe");
      await once(client, "close");
      return Buffer.concat(chunks).toString();
    };
    const rotate = (generation: string) => {
      symlinkSync(generation, join(volume, "..next"));
      renameSync(join(volume, "..next"), join(volume, "..data"));
    };
    await waitReady(204, "first");
    assert.equal(await probe(), "synthetic-rotation-probe");
    const pooled = net.connect(port, "127.0.0.1");
    pooled.on("error", () => {});
    t.after(() => pooled.destroy());
    const firstReply = once(pooled, "data");
    pooled.write("before-rotation");
    assert.equal((await firstReply)[0].toString(), "before-rotation");
    upstream.setSecureContext({ key, cert: rotatedCert });
    assert.equal(await probe(), "");
    rotate("second");
    await waitReady(204, "second");
    assert.equal(await probe(), "synthetic-rotation-probe");
    const nextReply = once(pooled, "data");
    pooled.write("after-rotation");
    assert.equal((await nextReply)[0].toString(), "after-rotation");
    pooled.destroy();
    rotate("invalid");
    await waitReady(503);
    rotate("second");
    await waitReady(204, "second");
    assert.equal(await probe(), "synthetic-rotation-probe");
    assert.equal(gate.exitCode, null);
    await assert.rejects(watchDatabaseCa(join(directory, "missing/ca.crt"), socketPath, 0), { code: "ENOENT" });
  });

  it("cuts sessions to a primary that stops answering instead of leaving them hanging", async (t) => {
    const held: tls.TLSSocket[] = [];
    let answering = true;
    const upstream = tls.createServer({ key, cert, ALPNProtocols: ["postgresql"] }, (socket) => {
      held.push(socket);
      socket.on("error", () => {});
      socket.on("data", (data) => {
        if (answering) socket.write(data);
      });
    });
    t.after(() => {
      for (const socket of held) socket.destroy();
      upstream.close();
    });
    const upstreamPort = await listen(upstream);
    const port = await freePort();
    const config = join(directory, "failover.cfg");
    writeFileSync(config, `global\n    nbthread 1\ndefaults\n    timeout connect 1s\n    timeout client 2s\n    timeout server 2s\nresolvers default\n    nameserver unused 127.0.0.1:53\n${DATABASE.replace("127.0.0.1:15432", `127.0.0.1:${port}`).replace(UPSTREAM, `127.0.0.1:${upstreamPort}`)}`);
    const gate = await startGate(config, { STALWART_DATABASE_CA_PATH: join(directory, "ca.crt") }, port);
    t.after(() => stopGate(gate));
    const pooled = net.connect(port, "127.0.0.1");
    pooled.on("error", () => {});
    t.after(() => pooled.destroy());
    const reply = once(pooled, "data");
    pooled.write("before-failure");
    assert.equal((await reply)[0].toString(), "before-failure");
    answering = false;
    upstream.close();
    pooled.write("during-failure");
    await once(pooled, "close", { signal: AbortSignal.timeout(10_000) });
  });

});
