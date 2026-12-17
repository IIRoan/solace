import { createHash } from "node:crypto";
import { watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { dirname } from "node:path";

function runtimeCommand(socketPath: string, command: string, timeoutMs = 10000): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let reply = "";
    socket.setTimeout(timeoutMs, () =>
      socket.destroy(new Error("runtime timeout")),
    );
    socket.on("connect", () => socket.end(`${command}\n`));
    socket.on("data", (chunk: Buffer) => {
      reply += chunk.toString();
      if (reply.length > 65536)
        socket.destroy(new Error("runtime response too large"));
    });
    socket.on("error", reject);
    socket.on("end", () => resolve(reply));
  });
}

export async function watchDatabaseCa(
  caPath: string,
  socketPath: string,
  readinessPort: number,
) {
  if (!/^\/[\w/.-]+$/.test(caPath)) throw new Error("invalid CA path");
  let loaded = "";
  let ready = false;
  let pending = false;
  let running = false;
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const server = createServer((request, response) => {
    if (ready) response.setHeader("ETag", `"${loaded}"`);
    response.writeHead(request.url === "/readyz" && ready ? 204 : 503).end();
  });

  const sync = async () => {
    if (running || stopped) return;
    running = true;
    try {
      while (pending && !stopped) {
        pending = false;
        const pem = await readFile(caPath, "utf8");
        if (pem.length > 65536 || !/-----BEGIN CERTIFICATE-----/.test(pem))
          throw new Error("invalid CA bundle");
        const digest = createHash("sha256").update(pem).digest("hex");
        if (digest === loaded) {
          ready = true;
          continue;
        }
        ready = false;
        const reply = await runtimeCommand(socketPath, "reload");
        if (!/\bSuccess=1\b/.test(reply))
          throw new Error("gateway reload rejected");
        loaded = digest;
        ready = true;
        console.info("Updated database CA trust");
      }
    } catch {
      ready = false;
      console.error("Database CA update failed; retrying");
      if (!stopped) retry = setTimeout(requestSync, 5000);
    } finally {
      running = false;
    }
  };
  function requestSync() {
    if (stopped) return;
    clearTimeout(retry);
    pending = true;
    sync().catch(() => {
      console.error("Database CA watcher failed");
      stop();
      process.exitCode = 1;
    });
  }
  // Kubelet replaces ..data symlinks, so watch the projected directory rather than the old inode.
  const watcher = watch(dirname(caPath), requestSync);
  watcher.on("error", () => {
    ready = false;
    stop();
    process.exitCode = 1;
  });
  function stop() {
    if (stopped) return;
    stopped = true;
    ready = false;
    clearTimeout(retry);
    watcher.close();
    server.close();
  }
  server.on("error", () => {
    console.error("Database CA readiness server failed");
    stop();
    process.exitCode = 1;
  });
  server.listen(readinessPort, "0.0.0.0");
  requestSync();
  return { stop, server };
}

async function main() {
  if (process.argv[2] === "--drain") {
    const reply = await runtimeCommand(
      "/tmp/solace-haproxy.sock",
      "shutdown frontend ft_rollout_ready; shutdown frontend ft_edge_admin",
      2000,
    );
    if (reply.trim()) throw new Error("gateway drain rejected");
    return;
  }
  const { stop } = await watchDatabaseCa("/etc/mail-database-ca/ca.crt", "/tmp/solace-haproxy-master.sock", 8087);
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

if ((import.meta as ImportMeta & { main: boolean }).main) {
  main().catch(() => {
    console.error(process.argv[2] === "--drain" ? "Gateway drain failed" : "Database CA watcher could not start");
    process.exitCode = 1;
  });
}
