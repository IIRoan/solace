/** Records what Stalwart's own PostgreSQL TLS accepts and refuses, to decide whether the gateway's database hop can go. */
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";

import { removeOwned, waitUntil } from "./probe-subject-search.mts";

const { values } = parseArgs({ options: { image: { type: "string", default: "localhost/solace-test-stalwart" } } });
const SECRET = "solace-test-direct-tls";
const HOST = "mail-database-rw";
const HYBRID = "X25519MLKEM768";

/** Stalwart 1.3.2. A different answer fails the probe, so an upgrade that closes a gap is noticed. */
const EXPECTED = {
  "hybrid-only server": "connected over TLSv1.3",
  "classical-only server": "connected over TLSv1.3",
  "untrusted CA": "refused: UnknownIssuer",
  "wrong hostname": "refused: certificate not valid for name",
  "server without TLS": "connected over plaintext",
  "CA replaced while running": "refused until restarted",
};

const directory = mkdtempSync(join(tmpdir(), "solace-direct-tls-"));
const name = `solace-direct-tls-${randomBytes(6).toString("hex")}`;
const networks: string[] = [];
const interrupted = new AbortController();
const stopped = new Promise<never>((_, reject) => interrupted.signal.addEventListener("abort", () => reject(new Error("interrupted"))));
const wait = <T,>(check: () => Promise<T>): Promise<T> => Promise.race([waitUntil(check), stopped]);
const execute = promisify(execFile);
async function podman(...args: string[]): Promise<string> {
  interrupted.signal.throwIfAborted();
  try {
    return (await execute("podman", args, { timeout: 90_000 })).stdout.trim();
  } catch {
    // The arguments hold passwords, so only the command's name is reported.
    throw new Error(`podman ${args[0]} failed`);
  }
}
const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: directory, stdio: "ignore" });
const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-noenc"];

function certificate(file: string, authority: string, hostname: string): void {
  writeFileSync(join(directory, "san"), `subjectAltName=DNS:${hostname}\nextendedKeyUsage=serverAuth\n`);
  openssl("req", "-new", ...ec, "-subj", `/CN=${hostname}`, "-keyout", `${file}.key`, "-out", `${file}.csr`);
  openssl("x509", "-req", "-in", `${file}.csr`, "-CA", `${authority}.crt`, "-CAkey", `${authority}.key`, "-CAcreateserial", "-days", "1", "-extfile", "san", "-out", `${file}.crt`);
}

/** Copies a certificate and its key to where PostgreSQL reads them; it refuses a key others can read. */
const install = (file: string) => `for part in crt key; do install -o postgres -m 600 /probe/${file}.$part /tmp/server.$part; done`;

type Pair = { exec: (command: string) => Promise<string>; sql: (query: string) => Promise<string>; database: string; mail: string };

/** A database on its own network under the production service name, and a Stalwart that connects to it directly. */
async function pair(id: string, certificateFile?: string, groups = `${HYBRID}:X25519:prime256v1`): Promise<Pair> {
  const network = `${name}-${id}`;
  const [database, mail] = [`${network}-pg`, `${network}-mail`];
  networks.push(network);
  const store = { "@type": "PostgreSql", host: HOST, port: 5432, database: "stalwart", authUsername: "stalwart", authSecret: { "@type": "EnvironmentVariable", variableName: "PGPASSWORD" }, useTls: true, tlsSettings: { "@type": "Custom", caCertificates: { "@type": "File", filePath: `/probe/${id}.trusted` }, verifyHostname: true }, allowInvalidCerts: false, connectTimeout: 3000, poolMaxConnections: 4 };
  writeFileSync(join(directory, `${id}.json`), JSON.stringify(store));
  copyFileSync(join(directory, "ca.crt"), join(directory, `${id}.trusted`));
  const settings = certificateFile ? `-c ssl=on -c ssl_cert_file=/tmp/server.crt -c ssl_key_file=/tmp/server.key -c ssl_groups=${groups} -c ssl_min_protocol_version=TLSv1.3` : "";
  const start = `${certificateFile ? `${install(certificateFile)}; ` : ""}exec docker-entrypoint.sh postgres -c log_connections=on ${settings}`;
  await podman("network", "create", "--internal", network);
  await podman("run", "-d", "--pull=never", "--name", database, "--network", network, "--network-alias", HOST, "--memory=256m", "-e", "POSTGRES_USER=stalwart", "-e", `POSTGRES_PASSWORD=${SECRET}`, "-v", `${directory}:/probe:ro,z`, "--entrypoint", "sh", "mirror.gcr.io/library/postgres:18", "-c", start);
  await wait(() => podman("exec", database, "pg_isready", "-h", "127.0.0.1", "-U", "stalwart"));
  await podman("run", "-d", "--pull=never", "--name", mail, "--network", network, "--memory=512m", "--user=0", "-e", `PGPASSWORD=${SECRET}`, "-e", "HOME=/tmp", "-v", `${directory}:/probe:ro,z`, "--entrypoint", "/usr/local/bin/stalwart", values.image, "--config", `/probe/${id}.json`);
  return {
    database,
    mail,
    exec: (command) => podman("exec", database, "sh", "-c", command),
    sql: (query) => podman("exec", database, "psql", "-U", "stalwart", "-Atc", query),
  };
}

/** Client sessions; one that is still starting does not say yet whether it uses TLS. */
const CLIENTS = "pg_stat_activity a LEFT JOIN pg_stat_ssl s ON s.pid = a.pid AND s.ssl WHERE a.client_addr IS NOT NULL AND a.state IS DISTINCT FROM 'starting'";

const logs = async (container: string) => {
  const { stdout, stderr } = await execute("podman", ["logs", container]);
  return stdout + stderr;
};

/** Waits until Stalwart holds database sessions or stops with its reason for refusing the certificate. */
function outcome({ sql, mail }: Pair): Promise<string> {
  return wait(async () => {
    const sessions = await sql(`SELECT DISTINCT coalesce(s.version, 'plaintext') FROM ${CLIENTS}`);
    if (sessions !== "") return `connected over ${sessions}`;
    const reason = /invalid peer certificate: (certificate not valid for name|\w+)/.exec(await logs(mail));
    assert.ok(reason, "no database session and no certificate error yet");
    assert.equal(await sql("SELECT count(*) FROM pg_tables WHERE schemaname = 'public'"), "0", "SQL ran before the refusal");
    return `refused: ${reason[1]}`;
  });
}

/** The status of a sign-in at a domain Stalwart has not cached: 401 with a database, 500 without. */
function signIn({ exec, mail }: Pair): Promise<string> {
  const unknown = Buffer.from(`user@${randomBytes(6).toString("hex")}.invalid:x`).toString("base64");
  return exec(`timeout 10 bash -c 'exec 3<>/dev/tcp/${mail}/8080; printf "GET /jmap/session HTTP/1.0\\r\\nAuthorization: Basic ${unknown}\\r\\n\\r\\n" >&3; read -r _ status _ <&3; echo $status'`);
}

async function replacedCa(): Promise<string> {
  const target = await pair("replaced", "server");
  const served = () => wait(async () => assert.equal(await signIn(target), "401"));
  const refusals = async () => (await logs(target.database)).split("could not accept SSL connection").length - 1;
  assert.equal(await outcome(target), "connected over TLSv1.3");
  await served();
  copyFileSync(join(directory, "other.crt"), join(directory, "replaced.trusted"));
  await target.exec(install("rotated"));
  await target.sql("SELECT pg_reload_conf()");
  await wait(() => target.exec(`PGPASSWORD=${SECRET} psql "host=127.0.0.1 user=stalwart sslmode=verify-ca sslrootcert=/probe/other.crt" -c "SELECT 1"`));
  const before = await refusals();
  await target.sql(`SELECT pg_terminate_backend(a.pid) FROM ${CLIENTS}`);
  for (let attempt = 0; attempt < 10; attempt++) {
    if ((await signIn(target)) !== "500") return "reconnected by itself";
    await sleep(2000);
  }
  assert.ok((await refusals()) - before >= 10, "a sign-in failed without trying the new certificate");
  await podman("restart", "-t", "2", target.mail);
  await served();
  return "refused until restarted";
}

/** Tries every removal, so one failure neither leaves the rest behind nor hides the probe's own error. */
async function cleanup(): Promise<void> {
  const containers = networks.flatMap((network) => [`${network}-pg`, `${network}-mail`]);
  const steps = [
    ...containers.map((container) => ["rm", "-f", "-v", "--ignore", "-t", "0", container]),
    ...networks.map((network) => ["network", "rm", "-f", network]),
  ];
  for (const step of steps) {
    await removeOwned(step).catch((error: Error) => {
      console.error(`Cleanup failed: ${error.message}`);
      process.exitCode = 1;
    });
  }
  rmSync(directory, { recursive: true, force: true });
}

// Node ends on a signal without running the finally block; the abort ends every scenario after its running podman command.
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => interrupted.abort());
stopped.catch(() => undefined);
try {
  for (const authority of ["ca", "other"]) {
    openssl("req", "-x509", ...ec, "-subj", `/CN=${authority}`, "-days", "1", "-keyout", `${authority}.key`, "-out", `${authority}.crt`);
  }
  certificate("server", "ca", HOST);
  certificate("wrong-host", "ca", "wrong.invalid");
  certificate("rotated", "other", HOST);
  const connect = async (...options: Parameters<typeof pair>) => outcome(await pair(...options));
  const scenarios: Record<keyof typeof EXPECTED, Promise<string>> = {
    "hybrid-only server": connect("hybrid", "server", HYBRID),
    "classical-only server": connect("classical", "server", "X25519"),
    "untrusted CA": connect("untrusted", "rotated"),
    "wrong hostname": connect("hostname", "wrong-host"),
    "server without TLS": connect("plaintext"),
    "CA replaced while running": replacedCa(),
  };
  // Every scenario settles before the cleanup, so none can start a container after it.
  const settled = await Promise.allSettled(Object.values(scenarios));
  const observed = Object.fromEntries(
    Object.keys(scenarios).map((scenario, index) => {
      const result = settled[index];
      return [scenario, result.status === "fulfilled" ? result.value : `failed: ${String(result.reason).slice(0, 300)}`];
    }),
  );
  console.log(JSON.stringify(observed, null, 2));
  assert.deepEqual(observed, EXPECTED);
} finally {
  await cleanup();
  // The interrupted checks keep retrying until their own deadline.
  if (interrupted.signal.aborted) process.exit(130);
}
