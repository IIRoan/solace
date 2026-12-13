import { describe, expect, it } from "bun:test";
import { spawn } from "node:child_process";
import { chmod, mkdtemp, readFile, rm } from "node:fs/promises";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type SecureVersion } from "node:tls";
import {
  buildProbeArgs,
  executeOpenSsl,
  observeProbeProcess,
  parseNegotiation,
  probeConfigSchema,
  probeTransport,
  type Execution,
  type Offer,
  type ProbeConfig,
} from "./crypto-transport";

const config = probeConfigSchema.parse({
  role: "database",
  service: "postgres",
  host: "database.example.com",
  port: 5432,
  serverName: "database-rw.example.com",
  caFile: "/tmp/example-ca.crt",
});

function transcript(group: Offer = "X25519MLKEM768"): string {
  return [
    "CONNECTION ESTABLISHED",
    "Protocol version: TLSv1.3",
    "Ciphersuite: TLS_AES_256_GCM_SHA384",
    "Peer certificate: CN=private.example.com",
    "Hash used: SHA256",
    "Signature type: RSA-PSS",
    "Verification: OK",
    `Negotiated TLS1.3 group: ${group}`,
    "DONE",
  ].join("\n");
}

function completed(output = transcript(), code = 0): Execution {
  return { outcome: "completed", code, output };
}

describe("crypto transport configuration", () => {
  it("sets hostname and chain verification for each protocol with no auth or application request", () => {
    for (const service of ["https", "smtp", "postgres"] as const) {
      const role =
        service === "postgres" ? "database" : service === "smtp" ? "mx" : "api";
      const args = buildProbeArgs(
        { ...config, role, service },
        "X25519MLKEM768",
      );
      expect(args).toContain("-verify_return_error");
      expect(args).toContain("-verify_hostname");
      expect(args).toContain("database-rw.example.com");
      expect(args).toContain("-tls1_3");
      expect(args).toContain("-CAfile");
      expect(args).toContain("-no-CApath");
      expect(args).toContain("-no-CAstore");
      expect(args).not.toContain("-keylogfile");
      expect(args).not.toContain("-ign_eof");
      expect(args.includes("-starttls")).toBe(service !== "https");
      if (service !== "https") expect(args.at(-1)).toBe(service);
    }
  });

  it("rejects URLs, credentials, shell/option injection, IPs, controls and malformed labels", () => {
    const hosts = [
      "https://example.com",
      "user:secret@example.com",
      "example.com/path",
      "example.com?token=secret",
      "-proxy",
      "example.com;id",
      "$(id)",
      "example.com\n-keylogfile",
      "127.0.0.1",
      "::1",
      "example.com:443",
      "bad_label.example.com",
      ".example.com",
      "example..com",
      "-bad.example.com",
    ];
    for (const value of hosts) {
      expect(
        probeConfigSchema.safeParse({ ...config, host: value }).success,
      ).toBe(false);
      expect(
        probeConfigSchema.safeParse({ ...config, serverName: value }).success,
      ).toBe(false);
    }
    for (const port of [0, 65536, 1.5, "443;id"]) {
      expect(probeConfigSchema.safeParse({ ...config, port }).success).toBe(
        false,
      );
    }
    for (const caFile of ["-keylogfile", "relative.pem", "/tmp/ca\n.pem"]) {
      expect(probeConfigSchema.safeParse({ ...config, caFile }).success).toBe(
        false,
      );
    }
    expect(
      probeConfigSchema.safeParse({ ...config, service: "https" }).success,
    ).toBe(false);
    expect(
      probeConfigSchema.safeParse({ ...config, password: "secret" }).success,
    ).toBe(false);
    expect(
      probeConfigSchema.safeParse({ ...config, timeoutMs: 20001 }).success,
    ).toBe(false);
  });

  it("does not execute anything when validation fails", async () => {
    let executions = 0;
    await expect(
      probeTransport({ ...config, host: "example.com;id" }, async () => {
        executions += 1;
        return completed();
      }),
    ).rejects.toThrow();
    expect(executions).toBe(0);
  });
});

describe("negotiated evidence", () => {
  it("records actual verified hybrid and classical groups, never application measurement", async () => {
    const report = await probeTransport(config, async (args) => {
      const group = args[args.indexOf("-groups") + 1];
      return completed(
        transcript(group === "X25519" ? "X25519" : "X25519MLKEM768"),
      );
    });
    expect(report.evidence).toBe("endpoint-capability");
    expect(report.applicationMeasurement).toBe(false);
    expect(report.results.map((result) => result.outcome)).toEqual([
      "verified",
      "verified",
    ]);
    expect(report.results.map((result) => result.exchange)).toEqual([
      "hybrid",
      "classical",
    ]);
    const json = JSON.stringify(report);
    for (const excluded of [
      "private.example.com",
      config.host,
      config.serverName,
      config.caFile,
    ]) {
      if (excluded) expect(json).not.toContain(excluded);
    }
  });

  it("supports OpenSSL 3 brief temp-key syntax", () => {
    const output = transcript("X25519").replace(
      "Negotiated TLS1.3 group: X25519",
      "Server Temp Key: X25519, 253 bits",
    );
    expect(parseNegotiation(completed(output), "X25519").outcome).toBe(
      "verified",
    );
  });

  it("fails closed on invalid CA, hostname, expired cert, nonzero exit and missing verification", () => {
    for (const reason of [
      "unable to get local issuer certificate",
      "hostname mismatch",
      "certificate has expired",
    ]) {
      const result = parseNegotiation(
        completed(`${transcript()}\nVerification error: ${reason}`, 1),
        "X25519MLKEM768",
      );
      expect(result.outcome).toBe("probe-failed");
      expect(JSON.stringify(result)).not.toContain(reason);
    }
    expect(
      parseNegotiation(
        completed(transcript().replace("Verification: OK", "")),
        "X25519MLKEM768",
      ).outcome,
    ).toBe("verification-unconfirmed");
    expect(
      parseNegotiation(
        completed(`${transcript()}\nVerification error: hostname mismatch`),
        "X25519MLKEM768",
      ).outcome,
    ).toBe("verification-unconfirmed");
  });

  it("rejects malformed, duplicate, contradictory, wrong-group and unknown algorithm output", () => {
    const outputs = [
      "",
      "supported groups: X25519MLKEM768",
      transcript().replace("TLSv1.3", "TLSv1.2"),
      transcript().replace("TLS_AES_256_GCM_SHA384", "private.example.com"),
      transcript().replace("RSA-PSS", "untrusted signature"),
      transcript("X25519"),
      `${transcript()}\nVerification: OK`,
      `${transcript()}\nNegotiated TLS1.3 group: X25519`,
      `${transcript()}\nServer Temp Key: X25519, 253 bits`,
      `${transcript()}\nPeer Temp Key: X25519, 253 bits`,
      `${transcript()}\nPeer Temp Key: X25519MLKEM768, 1216 bits\nPeer Temp Key: X25519MLKEM768, 1216 bits`,
    ];
    for (const output of outputs) {
      expect(
        parseNegotiation(completed(output), "X25519MLKEM768").outcome,
      ).not.toBe("verified");
    }
  });

  it("reports generic failures for unavailable clients, unsupported groups and timeouts", async () => {
    for (const outcome of [
      "timeout",
      "output-limit",
      "execution-failed",
    ] as const) {
      const report = await probeTransport(config, async () => ({
        outcome,
        code: null,
        output: "secret",
      }));
      expect(report.results.every((result) => result.outcome === outcome)).toBe(
        true,
      );
      expect(JSON.stringify(report)).not.toContain("secret");
    }
    const report = await probeTransport(config, async () => {
      throw new Error("secret");
    });
    expect(report.results[0]?.outcome).toBe("execution-failed");
    expect(
      parseNegotiation(
        completed("unsupported group secret", 1),
        "X25519MLKEM768",
      ).outcome,
    ).toBe("probe-failed");
  });
});

describe("bounded local process capture without network", () => {
  it("keeps rejected CLI arguments and exceptions out of diagnostics", async () => {
    const child = spawn(
      process.execPath,
      [
        `${import.meta.dir}/crypto-transport-cli.ts`,
        "--role",
        "api",
        "--service",
        "https",
        "--host",
        "https://user:secret@example.com/path",
        "--port",
        "443",
        "--server-name",
        "example.com",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const result = await observeProbeProcess(child, 2000);
    expect(result.code).toBe(1);
    expect(result.output).toBe(
      '{"outcome":"invalid-configuration-or-execution"}\n',
    );
  });

  it("kills a timed-out child and discards its output", async () => {
    const child = spawn(
      process.execPath,
      ["-e", "process.stdout.write('secret');setInterval(()=>{},1000)"],
      {
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const result = await observeProbeProcess(child, 100);
    expect(result).toEqual({ outcome: "timeout", code: null, output: "" });
    expect(child.signalCode).toBe("SIGKILL");
  });

  it("kills output flooding across stdout/stderr without returning partial sensitive data", async () => {
    const child = spawn(
      process.execPath,
      [
        "-e",
        "process.stderr.write('x'.repeat(65536));setInterval(()=>{},1000)",
      ],
      {
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const result = await observeProbeProcess(child, 2000);
    expect(result.outcome).toBe("output-limit");
    expect(result.output).toBe("");
    expect(child.signalCode).toBe("SIGKILL");
  });

  it("handles missing binaries generically", async () => {
    const child = spawn("/nonexistent-crypto-transport-executable", [], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    expect(await observeProbeProcess(child, 1000)).toEqual({
      outcome: "execution-failed",
      code: null,
      output: "",
    });
  });
});

async function makeLocalCertificate(directory: string, name: string) {
  const key = join(directory, `${name}.key`);
  const cert = join(directory, `${name}.crt`);
  const result = await executeOpenSsl(
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-days",
      "1",
      "-subj",
      `/CN=${name}.invalid`,
      "-addext",
      "subjectAltName=DNS:localhost",
      "-addext",
      "basicConstraints=critical,CA:TRUE",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    5000,
  );
  if (result.outcome !== "completed" || result.code !== 0) {
    throw new Error("Local certificate fixture generation failed");
  }
  await chmod(key, 0o600);
  return { key, cert };
}

async function withLocalTls(
  files: { key: string; cert: string },
  version: SecureVersion,
  test: (port: number) => Promise<void>,
): Promise<void> {
  const sockets = new Set<Socket>();
  const server = createServer(
    {
      key: await readFile(files.key),
      cert: await readFile(files.cert),
      minVersion: version,
      maxVersion: version,
      ecdhCurve: "X25519",
      handshakeTimeout: 2000,
    },
    (socket) => socket.end(),
  );
  server.on("tlsClientError", () => {});
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "localhost", () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Local TLS listener unavailable");
    await test(address.port);
  } finally {
    for (const socket of sockets) socket.destroy();
    if (server.listening) {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => {
          if (error) reject(new Error("Local TLS listener cleanup failed"));
          else resolve();
        }),
      );
    }
  }
}

describe("ephemeral real loopback TLS verification", () => {
  it("verifies the actual handshake and rejects wrong hostname, wrong CA and TLS 1.2", async () => {
    const directory = await mkdtemp(join(tmpdir(), "crypto-transport-"));
    try {
      const trusted = await makeLocalCertificate(directory, "trusted");
      const untrusted = await makeLocalCertificate(directory, "untrusted");
      const probe = async (
        port: number,
        overrides: Partial<ProbeConfig> = {},
      ) => {
        const input = probeConfigSchema.parse({
          role: "api",
          service: "https",
          host: "localhost",
          serverName: "localhost",
          port,
          caFile: trusted.cert,
          timeoutMs: 2000,
          ...overrides,
        });
        const execution = await executeOpenSsl(
          buildProbeArgs(input, "X25519"),
          input.timeoutMs,
        );
        return parseNegotiation(execution, "X25519");
      };
      await withLocalTls(trusted, "TLSv1.3", async (port) => {
        const valid = await probe(port);
        expect(valid.outcome).toBe("verified");
        expect(valid).toMatchObject({
          protocol: "TLSv1.3",
          group: "X25519",
          exchange: "classical",
        });
        expect(
          (await probe(port, { serverName: "wrong.example.com" })).outcome,
        ).toBe("probe-failed");
        expect((await probe(port, { caFile: untrusted.cert })).outcome).toBe(
          "probe-failed",
        );
        expect((await probe(port)).outcome).toBe("verified");
      });
      await withLocalTls(trusted, "TLSv1.2", async (port) => {
        expect((await probe(port)).outcome).toBe("probe-failed");
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 20000);
});
