/** Start, probe and stop the disposable E2E Postgres, Stalwart and S3 services. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { backendPid, directory, download, extract, glob, host, REPO, spawnManaged, stopManaged, unpack } from "./common.ts";

const STALWART = "http://127.0.0.1:58080";
const ADMIN = "solace-test-admin-local";
const AUTHORIZATION = { Authorization: `Basic ${btoa(`admin:${ADMIN}`)}` };
const USER_ROLE_CALLS = [
  ["x:Role/query", {}, "q"],
  ["x:Role/get", { "#ids": { resultOf: "q", name: "x:Role/query", path: "/ids" }, properties: ["id", "description"] }, "g"],
];

type RoleResponses = { methodResponses: [string, { list: { id: string; description: string }[] }][] };

async function userRoleId(): Promise<string> {
  const response = await fetch(`${STALWART}/jmap/`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...AUTHORIZATION },
    body: JSON.stringify({ using: ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"], methodCalls: USER_ROLE_CALLS }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`JMAP call failed with HTTP ${response.status}`);
  const { methodResponses }: RoleResponses = await response.json();
  const role = methodResponses[1][1].list.find(({ description }) => description === "User");
  if (!role) throw new Error("Built-in User role not found");
  return role.id;
}

async function startS3(privateDir: string): Promise<void> {
  const env = {
    ...process.env,
    COM_ADOBE_TESTING_S3MOCK_STORE_INITIAL_BUCKETS: "solace-test-avatars",
    COM_ADOBE_TESTING_S3MOCK_STORE_ROOT: join(privateDir, "avatars"),
    SERVER_ADDRESS: "127.0.0.1",
  };
  const options = ["--server.port=0", "--com.adobe.testing.s3mock.http-port=59000"];
  spawnManaged("s3", ["java", "-Xmx512m", "-jar", download("s3mock"), ...options], env);
  await host.waitUrl("http://127.0.0.1:59000/solace-test-avatars");
}

async function startStalwart(privateDir: string, binary: string, cli: string): Promise<void> {
  const config = join(privateDir, "stalwart.json");
  writeFileSync(config, JSON.stringify({ "@type": "RocksDb", path: join(privateDir, "mail-store") }));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    STALWART_RECOVERY_ADMIN: `admin:${ADMIN}`,
    STALWART_RECOVERY_MODE_PORT: new URL(STALWART).port,
    STALWART_RECOVERY_MODE: "1",
  };
  const start = async () => {
    const child = spawnManaged("stalwart", [binary, "--config", config], env);
    await host.waitUrl(`${STALWART}/jmap/session`, AUTHORIZATION);
    return child;
  };
  const apply = async (plan: string) => {
    const path = join(privateDir, "mail-plan.ndjson");
    writeFileSync(path, `${plan}\n`);
    host.run([cli, "--url", STALWART, "--user", "admin", "--password", ADMIN, "apply", "--file", path, "--quiet"]);
    await stopManaged("stalwart");
    await start();
  };

  const child = await start();
  if (child.exitCode !== null || child.signalCode !== null) throw new Error("The isolated Stalwart process exited");
  // The running recovery-mode process applies the first plan; every restart after it leaves recovery mode.
  delete env.STALWART_RECOVERY_MODE;
  const listener = (name: string, address: string) => ({
    name,
    protocol: name,
    bind: { [address]: true },
    useTls: false,
    implicitTls: false,
  });
  const value = { "e2e-http": listener("http", new URL(STALWART).host), "e2e-smtp": listener("smtp", "127.0.0.1:2525") };
  await apply(JSON.stringify({ "@type": "reconcile", object: "NetworkListener", matchOn: ["name"], value }));
  const substitutions = {
    SOLACE_TEST_USER_ROLE_ID: await userRoleId(),
    SOLACE_TEST_PROVISIONER_PASSWORD: "solace-test-provisioner-local",
    SOLACE_TEST_NOREPLY_PASSWORD: "solace-test-noreply-local",
  };
  const plans = ["stalwart/provisioner-role.ndjson", "test-env/plan.ndjson"];
  let plan = plans.map((path) => readFileSync(join(REPO, "apps/stalwart", path), "utf8")).join("\n");
  for (const [key, text] of Object.entries(substitutions)) plan = plan.replaceAll(`\${${key}}`, text);
  await apply(plan);
}

/** Homebrew builds PostgreSQL from source on Intel Macs, so macOS uses zonky's universal embedded binaries instead. */
function postgresBin(): string {
  const jar = download("postgres-macos");
  const destination = join(dirname(jar), "postgres-macos");
  const bin = join(destination, "bin");
  if (existsSync(join(bin, "pg_ctl"))) return bin;
  extract(jar, destination);
  const bundles = glob("*.txz", destination);
  if (bundles.length !== 1) throw new Error("Could not locate the PostgreSQL bundle");
  extract(bundles[0], destination);
  return bin;
}

async function startMacos(): Promise<void> {
  const privateDir = join(directory(), "private");
  const pg = postgresBin();
  const data = join(privateDir, "postgres");
  const passwordFile = join(privateDir, "postgres-password");
  const password = "solace-test-pg";
  writeFileSync(passwordFile, password);
  const authentication = ["--pwfile", passwordFile, "--auth-host=scram-sha-256", "--auth-local=trust"];
  host.run([join(pg, "initdb"), "-D", data, "-U", "solace_test", ...authentication], { stdout: "ignore" });
  // The bundle has no createdb, so single-user mode creates the database as the bootstrap superuser.
  host.run([join(pg, "postgres"), "--single", "-D", data, "postgres"], { input: "CREATE DATABASE solace_test\n", stdout: "ignore" });
  const options = `-h 127.0.0.1 -p 55432 -k ${privateDir}`;
  const log = join(privateDir, "postgres.log");
  host.run([join(pg, "pg_ctl"), "-D", data, "-l", log, "-o", options, "-w", "start"], { stdout: "ignore" });
  const architecture = process.arch === "arm64" ? "arm64" : "x86_64";
  const binary = unpack(`stalwart-${architecture}`, "stalwart");
  await startStalwart(privateDir, binary, unpack(`stalwart-cli-${architecture}`, "stalwart-cli"));
  await startS3(privateDir);
}

const API_HEALTH = `http://127.0.0.1:${process.env.SOLACE_E2E_API_PORT || "4001"}/api/health`;

export async function waitApi(): Promise<void> {
  if (backendPid() === null) throw new Error("The disposable backend did not start");
  await host.waitUrl(API_HEALTH);
}

/** Starts the disposable API, again if it exits or stays unready while the services it connects to settle beside a booting device. */
export async function serveApi(command = [join(REPO, "target/debug/xtask"), "e2e", "serve"], attempts = 3, pauseMs = 5000) {
  for (let attempt = 1; ; attempt++) {
    const child = spawnManaged("backend", command, process.env);
    writeFileSync(join(directory(), "private/backend.pid"), String(child.pid));
    const exited = new Promise<boolean>((resolve) => child.once("exit", () => resolve(false)));
    const ready = await Promise.race([host.waitUrl(API_HEALTH, {}, 60).then(() => true, () => false), exited]);
    if (ready) return;
    if (child.exitCode === null) child.kill("SIGKILL");
    if (attempt === attempts) throw new Error("The disposable API did not become ready");
    console.log(`The disposable API was not ready; starting it again (attempt ${attempt + 1} of ${attempts})`);
    await Bun.sleep(pauseMs);
  }
}

export async function stopServices(): Promise<void> {
  const privateDir = join(directory(), "private");
  const pid = existsSync(join(privateDir, "backend.pid")) && backendPid();
  if (pid) {
    process.kill(pid, "SIGCONT");
    process.kill(pid, "SIGTERM");
  }
  for (const name of ["emulator", "s3", "stalwart"]) await stopManaged(name);
  if (process.platform === "darwin") {
    for (const path of glob("device.json", privateDir)) {
      const { id }: { id: string } = JSON.parse(readFileSync(path, "utf8"));
      host.attempt(["xcrun", "simctl", "shutdown", id], { timeout: 60_000 });
      host.attempt(["xcrun", "simctl", "delete", id], { timeout: 60_000 });
    }
    const data = join(privateDir, "postgres");
    if (existsSync(data)) {
      host.attempt([join(postgresBin(), "pg_ctl"), "-D", data, "-m", "fast", "stop"], { timeout: 60_000 });
    }
  } else if (process.env.GITHUB_ACTIONS === "true") {
    host.attempt(["podman", "rm", "-f", "solace-test-pg", "solace-test-stalwart", "solace-test-s3"], { timeout: 60_000 });
  }
}

export async function startServices(): Promise<void> {
  if (process.platform === "darwin") await startMacos();
  else host.run([join(REPO, "target/debug/xtask"), "test-env", "up"]);
}

if (import.meta.main) {
  directory();
  const command = process.argv[2];
  if (command === "start") await startServices();
  else if (command === "serve") await serveApi();
  else if (command === "stop") await stopServices();
  else throw new Error("Choose start, serve or stop");
}
