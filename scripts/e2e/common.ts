/** Shared helpers for the isolated native and web end-to-end harnesses. */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import tools from "./tools.json" with { type: "json" };

export const REPO = join(import.meta.dirname, "../..");
export const APPS = ["calendar", "mail"] as const;
export type AppName = (typeof APPS)[number];

export function directory(): string {
  const { SOLACE_E2E, SOLACE_E2E_DIR = "" } = process.env;
  const root = resolve(SOLACE_E2E_DIR);
  if (SOLACE_E2E !== "1" || !SOLACE_E2E_DIR || basename(root) !== "solace-e2e") {
    throw new Error("Set SOLACE_E2E=1 and SOLACE_E2E_DIR to an isolated solace-e2e directory");
  }
  mkdirSync(join(root, "artifacts"), { recursive: true });
  mkdirSync(join(root, "private"), { recursive: true, mode: 0o700 });
  chmodSync(join(root, "private"), 0o700);
  return root;
}

type RunOptions = { cwd?: string; env?: NodeJS.ProcessEnv; input?: string; stdout?: "inherit" | "ignore" | "pipe" };

function run([file, ...args]: readonly string[], { stdout = "inherit", ...options }: RunOptions = {}): string {
  const result = spawnSync(file, args, {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: Infinity,
    stdio: ["pipe", stdout, "inherit"],
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Command failed (${result.status ?? result.signal}): ${file}`);
  return result.stdout ?? "";
}

function output(command: readonly string[], options: RunOptions = {}): string {
  return run(command, { ...options, stdout: "pipe" }).trim();
}

type AttemptOptions = { env?: NodeJS.ProcessEnv; timeout?: number; stdoutFile?: string; stderrFile?: string };
type Attempt = { status: number | null; stdout: string; error?: NodeJS.ErrnoException };

/** Runs a command that may fail or hang, such as one that only gathers evidence. */
function attempt([file, ...args]: readonly string[], { stdoutFile, stderrFile, ...options }: AttemptOptions = {}): Attempt {
  const [stdout, stderr] = [stdoutFile, stderrFile].map((path) => (path ? openSync(path, "w") : "pipe"));
  try {
    const result = spawnSync(file, args, {
      cwd: REPO,
      encoding: "utf8",
      maxBuffer: Infinity,
      timeout: 15_000,
      killSignal: "SIGKILL",
      stdio: ["ignore", stdout, stderr],
      ...options,
    });
    return { ...result, stdout: result.stdout ?? "" };
  } finally {
    for (const fd of [stdout, stderr]) if (typeof fd === "number") closeSync(fd);
  }
}

function processArguments(pid: number): string {
  return attempt(["ps", "-p", String(pid), "-o", "args="]).stdout;
}

async function waitUrl(url: string, headers: Record<string, string> = {}, seconds = 120): Promise<void> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(3000) }).catch(() => null);
    if (response?.status === 200) return;
    await Bun.sleep(1000);
  }
  throw new Error(`Local test service did not become ready: ${url}`);
}

/** Everything that reaches beyond this process and its files; replaced in tests. */
export const host = { run, output, attempt, processArguments, waitUrl };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isWithinDirectory(root: string, path: string): boolean {
  const rest = relative(root, path);
  return !rest.startsWith("..") && !isAbsolute(rest);
}

/** Sorted paths a pattern matches below a directory; its wildcards never follow links. */
export function glob(pattern: string, cwd: string, onlyFiles = true): string[] {
  if (!existsSync(cwd)) return [];
  return [...new Bun.Glob(pattern).scanSync({ cwd, absolute: true, dot: true, onlyFiles })].sort();
}

type Tool = keyof typeof tools;

/** Downloads a tool pinned in tools.json unless an intact copy is already there. */
export function download(name: Tool): string {
  const { url, sha256 } = tools[name];
  const target = join(directory(), "private/tools", basename(url));
  const intact = () => {
    try {
      return createHash("sha256").update(readFileSync(target)).digest("hex") === sha256;
    } catch {
      return false;
    }
  };
  if (intact()) return target;
  run(["curl", "-fsSL", "--proto", "=https", "--retry", "3", "--speed-time", "120", "--create-dirs", "-o", target, url]);
  if (!intact()) throw new Error(`Checksum mismatch for ${name}`);
  return target;
}

/** Extracts an archive whose entries all stay inside the destination. */
export function extract(archive: string, destination: string): void {
  const zip = /\.(zip|jar)$/.test(archive);
  const entries = output(zip ? ["unzip", "-Z1", archive] : ["tar", "-tf", archive]).split("\n");
  if (!entries.every((entry) => isWithinDirectory(destination, resolve(destination, entry)))) {
    throw new Error("Unsafe archive path");
  }
  mkdirSync(destination, { recursive: true });
  run(zip ? ["unzip", "-oq", archive, "-d", destination] : ["tar", "-xf", archive, "-C", destination]);
}

export function unpack(name: Tool, executable: string): string {
  const archive = download(name);
  const destination = join(dirname(archive), name);
  extract(archive, destination);
  const matches = glob(`**/${executable}`, destination);
  if (matches.length !== 1) throw new Error(`Could not locate ${executable}`);
  chmodSync(matches[0], 0o755);
  return matches[0];
}

export function backendPid(): number | null {
  const pid = Number(readFileSync(join(directory(), "private/backend.pid"), "utf8"));
  return pid > 1 && host.processArguments(pid).includes("xtask e2e serve") ? pid : null;
}

export function spawnManaged(name: string, command: readonly string[], env?: NodeJS.ProcessEnv): ChildProcess {
  const privateDir = join(directory(), "private");
  const log = openSync(join(privateDir, `${name}.log`), "a");
  const child = spawn(command[0], command.slice(1), { cwd: REPO, env, stdio: ["ignore", log, log], detached: true });
  closeSync(log);
  child.unref();
  writeFileSync(join(privateDir, `${name}.process.json`), JSON.stringify({ pid: child.pid, command }));
  return child;
}

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

export async function stopManaged(name: string): Promise<void> {
  for (const manifest of glob(`${name}.process.json`, join(directory(), "private"))) {
    const { pid, command }: { pid: number; command: string[] } = JSON.parse(readFileSync(manifest, "utf8"));
    const running = host.processArguments(pid);
    if (pid > 1 && command.every((argument) => running.includes(argument))) {
      process.kill(-pid, "SIGTERM");
      for (let attempt = 0; attempt < 30 && isRunning(pid); attempt++) await Bun.sleep(200);
    }
    rmSync(manifest);
  }
}
