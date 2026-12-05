/** The production database hop requires authenticated TLS even when the upstream refuses encryption. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import tls from "node:tls";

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
  ]) {
    assert.ok(DATABASE.includes(option), option);
  }
  assert.doesNotMatch(DATABASE, /verify none|\bbackup\b|\bcheck\b/);
});

describe("PostgreSQL TLS gateway", { skip: HAPROXY ? false : "set HAPROXY_TEST_BINARY", timeout: 30_000 }, () => {
  let directory: string;
  let key: Buffer;
  let cert: Buffer;
  let wrongHost: Buffer;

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
});
