import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { freePort, HAPROXY, listen, PROXY_V2_COMMAND, readExact, ROOT, serve, startGate, stopGate } from "./gate-helpers.mts";

async function forwardedPort(port: number): Promise<number> {
  const socket = net.connect(port, "127.0.0.1");
  try {
    await once(socket, "connect");
    const header = await readExact(socket, 28);
    assert.ok(header.subarray(0, 13).equals(PROXY_V2_COMMAND));
    assert.equal(header[13], 0x11);
    return header.readUInt16BE(26);
  } finally {
    socket.destroy();
  }
}

test("Only the return listener reports the MX port to Stalwart in PROXY v2", { skip: !HAPROXY }, async () => {
  const patch = readFileSync(join(ROOT, "vps/postfix-return-route.patch"), "utf8");
  const hunk = patch.match(/^ frontend ft_smtp\n[\s\S]*?^     default_backend bk_smtp$/m);
  assert.ok(hunk);
  const frontend = hunk[0].replace(/^[ +]/gm, "");
  const port = Number(patch.match(/smtp:\[127\.0\.0\.1\]:(\d+)/)?.[1]);
  assert.ok(port > 1023);
  const upstream = serve(async (socket) => {
    socket.end(await readExact(socket, 28));
  });
  const dir = mkdtempSync(join(tmpdir(), "solace-mx-"));
  const file = join(dir, "haproxy.cfg");
  try {
    const target = await listen(upstream);
    const listener = await freePort();
    writeFileSync(file, `defaults
    mode tcp
    timeout connect 3s
    timeout client 3s
    timeout server 3s
${frontend.replace("bind *:25", "bind 127.0.0.1:" + listener)}
backend bk_smtp
    server local 127.0.0.1:${target} send-proxy-v2
`);
    const gate = await startGate(file, {}, listener);
    try {
      assert.equal(await forwardedPort(port), 25);
      assert.equal(await forwardedPort(listener), listener);
    } finally {
      await stopGate(gate);
    }
  } finally {
    upstream.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
