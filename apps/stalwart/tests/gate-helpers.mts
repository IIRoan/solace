/** Shared fixtures for the Stalwart gateway tests. */
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import net from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const ROOT = join(import.meta.dirname, "..");
export const KEY = "k".repeat(64);
export const HAPROXY = process.env.HAPROXY_TEST_BINARY ?? "";
/** The PROXY v2 signature, then version 2 with the PROXY command. */
export const PROXY_V2_COMMAND = Buffer.from("\r\n\r\n\0\r\nQUIT\n!");

export async function listen(server: net.Server, port = 0, host = "127.0.0.1"): Promise<number> {
  server.listen(port, host);
  await once(server, "listening");
  return (server.address() as net.AddressInfo).port;
}

export async function freePort(): Promise<number> {
  const server = net.createServer();
  let port: number;
  try {
    port = await listen(server, 0, "::");
  } catch {
    port = await listen(server, 0, "127.0.0.1");
  }
  const closed = once(server, "close");
  server.close();
  await closed;
  return port;
}

export async function canConnect(port: number): Promise<boolean> {
  const socket = net.connect(port, "127.0.0.1");
  try {
    await once(socket, "connect");
    return true;
  } catch {
    return false;
  } finally {
    socket.destroy();
  }
}

/** A server that drops a connection when its handler fails and ignores peers that reset. */
export function serve(handle: (socket: net.Socket) => Promise<void>): net.Server {
  return net.createServer((socket) => {
    socket.on("error", () => {});
    handle(socket).catch(() => socket.destroy());
  });
}

/** Reads exactly `size` bytes and leaves the rest of the stream to the next reader. */
export async function readExact(socket: net.Socket, size: number): Promise<Buffer> {
  let data = Buffer.alloc(0);
  for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
    data = Buffer.concat([data, chunk]);
    if (data.length < size) continue;
    socket.unshift(data.subarray(size));
    return data.subarray(0, size);
  }
  throw new Error("connection closed early");
}

/** Reads a PROXY v2 header and returns the address it names as the client. */
export async function readProxySource(socket: net.Socket): Promise<string> {
  const header = await readExact(socket, 16);
  if (!header.subarray(0, 13).equals(PROXY_V2_COMMAND)) throw new Error("PROXY v2 header missing");
  const addresses = await readExact(socket, header.readUInt16BE(14));
  if (header[13] === 0x11) return addresses.subarray(0, 4).join(".");
  const groups = addresses.subarray(0, 16).toString("hex").match(/.{4}/g) ?? [];
  return new URL(`http://[${groups.join(":")}]`).hostname.slice(1, -1);
}

/** Stands in for Stalwart: records the PROXY v2 source, path and headers of each request. */
export class ProxyV2Upstream {
  readonly requests: { source: string; path?: string; headers: http.IncomingHttpHeaders }[] = [];
  responseHeaders: [string, string][] = [];
  rolloutStatus = 200;
  readonly server = serve(async (socket) => {
    const source = await readProxySource(socket);
    const server = http.createServer((request, response) => {
      response.setHeader("Connection", "close");
      if (request.headers["user-agent"] === "solace-rollout-check") {
        response.writeHead(this.rolloutStatus).end();
        return;
      }
      this.requests.push({ source, path: request.url, headers: request.headers });
      for (const [name, value] of this.responseHeaders) response.appendHeader(name, value);
      response.end("ok");
    });
    server.emit("connection", socket);
  });
}

export async function startGate(config: string, env: NodeJS.ProcessEnv, port: number, args: string[] = []): Promise<ChildProcess> {
  const gate = spawn(HAPROXY, [...args, "-db", "-f", config], { env: { ...process.env, STALWART_STARTUP_PORT: String(await freePort()), ...env }, stdio: "inherit" });
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (gate.exitCode !== null) throw new Error("gate configuration failed");
    if (await canConnect(port)) return gate;
    await sleep(50);
  }
  await stopGate(gate);
  throw new Error("gate did not start");
}

export async function stopGate(gate: ChildProcess): Promise<void> {
  if (gate.exitCode !== null) return;
  gate.kill();
  await once(gate, "exit", { signal: AbortSignal.timeout(5000) });
}

/** Sends the path exactly as written, unlike `fetch`, and follows no redirect. */
export async function httpRequest(options: http.RequestOptions & { port: number; path: string }, body?: string) {
  const signal = AbortSignal.timeout(7000);
  const request = http.request({ host: "127.0.0.1", agent: false, signal, ...options }).end(body);
  const [response]: http.IncomingMessage[] = await once(request, "response");
  response.resume();
  return { status: response.statusCode, headers: response.headers };
}
