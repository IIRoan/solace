import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { text } from "node:stream/consumers";
import { after, before, describe, it, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { freePort, listen, ROOT, serve } from "./gate-helpers.mts";

let directory: string;

before(() => {
  directory = mkdtempSync(join(tmpdir(), "solace-healthcheck-"));
  execFileSync("rustc", ["--edition=2024", "-Dwarnings", join(ROOT, "scripts/healthcheck.rs"), "-o", join(directory, "stalwart-healthcheck")]);
});
after(() => {
  if (directory) rmSync(directory, { recursive: true, force: true });
});

const BODY = "private-backend-response";

/** Serves one status behind a PROXY v1 header and records the lines of each request. */
async function readiness(t: TestContext, status = 200, delayMs = 0, headersEnd = "\r\n") {
  const requests: string[][] = [];
  const server = serve(async (socket) => {
    const lines: string[] = [];
    for await (const line of createInterface(socket)) {
      if (!line) break;
      lines.push(line);
    }
    requests.push(lines);
    await sleep(delayMs);
    socket.write(`HTTP/1.1 ${status} Test\r\nContent-Length: ${BODY.length}\r\nConnection: close\r\n${headersEnd}${BODY}`);
    socket.destroySoon();
  });
  t.after(() => server.close());
  return { port: await listen(server), requests };
}

async function probe(port: number | string) {
  const env = { ...process.env, STALWART_HTTP_PORT: String(port), ALL_PROXY: "http://192.0.2.1:9", NO_PROXY: "" };
  const child = spawn(join(directory, "stalwart-healthcheck"), [], { env, timeout: 8000 });
  const [[code], stdout, stderr] = await Promise.all([once(child, "close"), text(child.stdout), text(child.stderr)]);
  return { code, stdout, stderr };
}

describe("HealthcheckTests", () => {
  it("invalid port is rejected", async () => {
    for (const port of ["not-a-port", "0", "65536", "+8080"]) {
      assert.deepEqual(await probe(port), { code: 1, stdout: "", stderr: "" });
    }
  });

  it("ready store passes with the required proxy header", async (t) => {
    const { port, requests } = await readiness(t);
    const { code, stdout, stderr } = await probe(port);
    assert.equal(code, 0, stderr);
    assert.equal(stdout, "");
    assert.match(requests[0][0], new RegExp(`^PROXY TCP4 127[.]0[.]0[.]1 127[.]0[.]0[.]1 [0-9]+ ${port}$`));
    assert.equal(requests[0][1], "GET /healthz/ready HTTP/1.1");
  });

  it("unavailable store fails without disclosing the response", async (t) => {
    const { port } = await readiness(t, 503);
    const { code, stdout, stderr } = await probe(port);
    assert.equal(code, 1);
    assert.equal(stdout, "");
    assert.ok(!stderr.includes(BODY));
  });

  it("redirects fail readiness", async (t) => {
    const { port } = await readiness(t, 302);
    assert.deepEqual(await probe(port), { code: 1, stdout: "", stderr: "" });
  });

  it("incomplete response headers fail without disclosing the response", async (t) => {
    const { port } = await readiness(t, 200, 0, "");
    assert.deepEqual(await probe(port), { code: 1, stdout: "", stderr: "" });
  });

  it("unresponsive store fails at the request deadline", async (t) => {
    const { port } = await readiness(t, 200, 5000);
    const start = performance.now();
    assert.equal((await probe(port)).code, 1);
    const elapsed = performance.now() - start;
    assert.ok(elapsed >= 2800 && elapsed < 4800, `probe lasted ${elapsed} ms`);
  });

  it("absent listener fails", async () => {
    assert.equal((await probe(await freePort())).code, 1);
  });
});
