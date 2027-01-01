/** Compare the cluster-wide and the node-local reload on two disposable Stalwart nodes that share PostgreSQL and Redis. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { connect, type TLSSocket } from "node:tls";
import { parseArgs } from "node:util";

import { CONFIG_DIR } from "./plan.mts";
import { CORE, getSession, jmapClient, PASSWORD, podman, waitUntil, withTarget } from "./probe-subject-search.mts";

type Container = {
  name: string;
  image: string;
  command?: string[];
  args?: string[];
  env: { name: string; value?: string }[];
  volumeMounts: { name: string; mountPath: string; readOnly?: boolean }[];
};
type Certificate = { certificate: string; privateKey: string };
type Node = { base: string; container: string; jmap: ReturnType<typeof jmapClient>; tlsPort: number };
type Action = "ReloadSettings" | "ReloadTlsCertificates";

const HOSTNAME = "mail.solace.test";
const SETTLE_MS = 500;
type Manifest = { spec: { template: { spec: { initContainers: Container[] } } } };
const { initContainers: INIT_CONTAINERS } = (Bun.YAML.parse(readFileSync(join(CONFIG_DIR, "deployment.yaml"), "utf8")) as Manifest).spec.template.spec;
const [REDIS_IMAGE = ""] = readFileSync(join(CONFIG_DIR, "../data.yaml"), "utf8").match(/(?<=image: )cgr\.dev\/chainguard\/redis:.+/) ?? [];

const { values } = parseArgs({ options: { image: { type: "string", default: "localhost/solace-test-stalwart" } } });

function selfSigned(days: number): Certificate {
  const subject = ["-subj", `/CN=${HOSTNAME}`, "-addext", `subjectAltName=DNS:${HOSTNAME}`, "-days", String(days)];
  const key = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", "-"];
  const pem = execFileSync("openssl", ["req", "-x509", ...key, ...subject], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const block = (label: string) => pem.match(new RegExp(`-----BEGIN ${label}-----[^]+?-----END ${label}-----`))?.[0] ?? "";
  return { certificate: block("CERTIFICATE"), privateKey: block("PRIVATE KEY") };
}

const CERTIFICATES = { first: selfSigned(30), second: selfSigned(60), third: selfSigned(90) };

const stored = ({ certificate, privateKey }: Certificate) => ({
  certificate: { "@type": "Text", value: certificate },
  privateKey: { "@type": "Text", secret: privateKey },
});

/** Opens a connection that trusts only this certificate, or resolves to undefined when the node does not serve it. */
function open({ tlsPort }: Node, { certificate }: Certificate): Promise<TLSSocket | undefined> {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port: tlsPort, servername: HOSTNAME, ca: certificate }, () => resolve(socket));
    socket.on("error", () => resolve(undefined));
    socket.on("close", () => resolve(undefined));
  });
}

/** Names the certificate that a new connection to this node gets. */
async function served(node: Node): Promise<string> {
  for (const [name, certificate] of Object.entries(CERTIFICATES)) {
    const socket = await open(node, certificate);
    socket?.destroy();
    if (socket) return name;
  }
  return "none of them";
}

function answers(socket: TLSSocket): Promise<boolean> {
  return new Promise((resolve) => {
    socket.once("data", (data) => resolve(String(data).startsWith("HTTP/1.1 200")));
    socket.once("close", () => resolve(false));
    socket.write(`GET /healthz/live HTTP/1.1\r\nHost: ${HOSTNAME}\r\n\r\n`);
  });
}

async function reload({ jmap }: Node, action: Action): Promise<boolean> {
  const [{ created }] = await jmap(["x:Action/set", { create: { reload: { "@type": action } } }]);
  return created?.reload !== undefined;
}

const reloadLocally = ({ container }: Node) => podman("kill", "--signal=HUP", container);

/** Returns the setting that the node applies, which can differ from the stored one. */
async function requestLimit({ base }: Node): Promise<number> {
  const { capabilities } = await getSession(base, "admin");
  return (capabilities[CORE] as { maxConcurrentRequests: number }).maxConcurrentRequests;
}

function listens({ container }: Node, port: number): boolean {
  const url = `http://127.0.0.1:${port}/healthz/live`;
  return spawnSync("podman", ["exec", container, "curl", "-sf", "-o", "/dev/null", url]).status === 0;
}

await withTarget(values.image, async ({ base: seed, network, run, server }) => {
  const directory = mkdtempSync(join(tmpdir(), "solace-reload-probe-"));
  const redis = `${network}-redis`;
  const configFile = join(directory, "config.json");

  /** Runs the Deployment's init containers in order, as the kubelet does, and returns the name of the first that fails. */
  const deploy = (...plan: object[]): string | undefined => {
    const volumes = mkdtempSync(join(directory, "pod-"));
    for (const name of ["plan", "rendered", "tmp"]) mkdirSync(join(volumes, name));
    copyFileSync(join(CONFIG_DIR, "render-plan.mts"), join(volumes, "plan/render-plan.mts"));
    writeFileSync(join(volumes, "plan/plan.ndjson"), plan.map((operation) => JSON.stringify(operation)).join("\n"));
    const failed = INIT_CONTAINERS.find(({ args = [], command = [], env, image, volumeMounts }) => {
      const variables = env.flatMap(({ name, value }) => (value === undefined ? [] : ["-e", `${name}=${value}`]));
      const login = ["-e", "STALWART_USER=admin", "-e", `STALWART_PASSWORD=${PASSWORD}`];
      const mounts = volumeMounts.map(({ name, mountPath, readOnly }) => `--volume=${join(volumes, name)}:${mountPath}:z${readOnly ? ",ro" : ""}`);
      const sandbox = ["--rm", "--network", network, "--read-only", "--cap-drop=all", "--userns=keep-id:uid=65532,gid=65532"];
      const [entrypoint, ...rest] = command;
      const program = entrypoint ? [`--entrypoint=${entrypoint}`, image, ...rest] : [image, ...args];
      return spawnSync("podman", ["run", ...sandbox, ...variables, ...login, ...mounts, ...program], { timeout: 120_000 }).status !== 0;
    });
    return failed?.name;
  };
  const limit = (maxConcurrentRequests: unknown) => ({ "@type": "update", object: "Jmap", value: { maxConcurrentRequests } });

  const start = (name: string, env: Record<string, string>, ...args: string[]): Node => {
    const container = `${network}-${name}`;
    const variables = { STALWART_HOSTNAME: `${name}.solace.test`, PGPASSWORD: PASSWORD, STALWART_RECOVERY_ADMIN: `admin:${PASSWORD}`, ...env };
    const volume = `--volume=${configFile}:/etc/stalwart/config.json:ro,z`;
    const options = ["--memory=768m", "--publish=127.0.0.1::8080", "--publish=127.0.0.1::443", "--entrypoint=/usr/local/bin/stalwart"];
    run(container, variables, volume, ...options, ...args, values.image, "--config=/etc/stalwart/config.json");
    const port = (internal: number) => Number(podman("port", container, String(internal)).split(":").at(-1));
    const base = `http://127.0.0.1:${port(8080)}`;
    return { base, container, jmap: jmapClient(base, [CORE, "urn:stalwart:jmap"], "admin"), tlsPort: port(443) };
  };

  try {
    const setup = jmapClient(seed, [CORE, "urn:stalwart:jmap"], "admin");
    const memory = { "@type": "Redis", url: `redis://${redis}:6379` };
    await setup(["x:InMemoryStore/set", { update: { singleton: memory } }], ["x:Coordinator/set", { update: { singleton: { "@type": "Default" } } }]);
    writeFileSync(configFile, podman("exec", server, "cat", "/etc/stalwart/config.json"));
    chmodSync(configFile, 0o644);
    podman("stop", server);
    run(redis, {}, "--pull=missing", "--memory=64m", REDIS_IMAGE, "--protected-mode", "no");
    const secret = { SOLACE_PROBE_SECRET: PASSWORD };
    const a = start("node-a", secret, "--network-alias=stalwart-management");
    let b = start("node-b", {});

    const subscribers = () => podman("exec", redis, "redis-cli", "CLIENT", "LIST", "TYPE", "pubsub").split("\n").filter(Boolean);
    const joined = () => waitUntil(() => assert.equal(subscribers().length, 2));
    const expect = async <T,>(step: string, read: (node: Node) => Promise<T>, onA: T, onB: T) => {
      // A node that ignores a message looks like one that has not received it yet.
      await sleep(SETTLE_MS);
      await waitUntil(async () => assert.deepEqual([await read(a), await read(b)], [onA, onB], step), 5000);
      console.log(`${step}: ${onA} on A, ${onB} on B`);
    };
    const store = (value: number) => a.jmap(["x:Jmap/set", { update: { singleton: { maxConcurrentRequests: value } } }]);
    const change = async (body: object) => (await a.jmap(["x:Certificate/set", body]))[0];
    const add = async (certificate: Certificate) => {
      const { created } = await change({ create: { added: stored(certificate) } });
      assert.ok(created?.added, "certificate refused");
      return created.added.id;
    };
    await Promise.all([a, b].map(requestLimit));
    await joined();

    await expect("Before any change", requestLimit, 32, 32);
    await store(33);
    await expect("Stored without a reload", requestLimit, 32, 32);
    reloadLocally(b);
    await expect("Local reload of B", requestLimit, 32, 33);
    assert.ok(await reload(a, "ReloadSettings"));
    await expect("Cluster reload through A", requestLimit, 33, 33);
    assert.equal(deploy(limit(32)), undefined);
    await expect("Reverted by the Deployment", requestLimit, 32, 32);

    assert.equal(deploy(limit(34), limit("many")), "apply", "a plan that fails must not be followed by a reload");
    await expect("Failed plan", requestLimit, 32, 32);
    assert.ok(await reload(a, "ReloadSettings"));
    await expect("Next reload applies what the failed plan had stored", requestLimit, 34, 34);

    const first = await add(CERTIFICATES.first);
    assert.ok(await reload(a, "ReloadSettings"));
    await expect("Settings reload after adding a certificate", served, "none of them", "none of them");
    reloadLocally(b);
    await expect("Local reload of B", served, "none of them", "first");
    assert.ok(await reload(a, "ReloadTlsCertificates"));
    await expect("Certificate reload through A", served, "first", "first");
    const connections = await Promise.all([a, b].map((node) => open(node, CERTIFICATES.first)));
    const stillOpen = async () => {
      for (const connection of connections) assert.ok(connection && (await answers(connection)), "an open connection was interrupted");
    };

    const refused = await change({ create: { added: stored({ ...CERTIFICATES.second, certificate: "invalid" }) } });
    assert.ok(refused.notCreated?.added);
    const unusable = await add({ ...CERTIFICATES.second, privateKey: "invalid" });
    assert.equal(await reload(a, "ReloadTlsCertificates"), false);
    await expect("Unusable key beside the working certificate", served, "first", "first");
    await change({ destroy: [unusable], update: { [first]: { privateKey: stored({ ...CERTIFICATES.first, privateKey: "invalid" }).privateKey } } });
    assert.equal(await reload(a, "ReloadTlsCertificates"), false);
    await expect("Unusable key in place of the working one", served, "none of them", "first");
    await stillOpen();
    await change({ update: { [first]: { privateKey: stored(CERTIFICATES.first).privateKey } } });
    const mismatched = await add({ ...CERTIFICATES.third, privateKey: CERTIFICATES.second.privateKey });
    assert.ok(await reload(a, "ReloadTlsCertificates"), "Stalwart now detects a key that belongs to another certificate");
    await expect("Key of another certificate", served, "none of them", "none of them");
    await stillOpen();
    await change({ destroy: [mismatched] });
    assert.ok(await reload(a, "ReloadTlsCertificates"));
    await expect("Mismatched certificate removed", served, "first", "first");
    await add(CERTIFICATES.second);
    assert.ok(await reload(b, "ReloadTlsCertificates"));
    await expect("Rotated through B", served, "second", "second");
    await stillOpen();

    const { IPAddress } = JSON.parse(podman("inspect", b.container))[0].NetworkSettings.Networks[network];
    const subscription = subscribers().find((client) => client.includes(` addr=${IPAddress}:`))?.match(/^id=(\d+)/)?.[1];
    assert.ok(subscription);
    await store(35);
    podman("pause", b.container);
    podman("exec", redis, "redis-cli", "CLIENT", "KILL", "ID", subscription);
    assert.ok(await reload(a, "ReloadSettings"));
    podman("unpause", b.container);
    await joined();
    await expect("B missed the message and caught up on its own", requestLimit, 35, 35);

    const webhook = (variableName: string) => {
      const hook = { enable: true, url: "https://example.com/hook", signatureKey: { "@type": "EnvironmentVariable", variableName } };
      return { "@type": "reconcile", object: "WebHook", matchOn: ["url"], value: { hook } };
    };
    const listener = { name: "extra", protocol: "http", bind: { "[::]:8444": true }, useTls: false };
    await a.jmap(["x:NetworkListener/set", { create: { listener } }]);
    assert.equal(deploy(limit(36), webhook("SOLACE_PROBE_SECRET")), undefined, "the reload answers for A alone");
    await expect("Setting that only B cannot load", requestLimit, 36, 35);
    assert.equal(await reload(b, "ReloadSettings"), false, "B reports its own error when it is asked");
    podman("rm", "-f", "-t", "0", b.container);
    b = start("node-b-restarted", secret);
    await requestLimit(b);
    await expect("B restarted with the variable it missed", requestLimit, 36, 36);
    await expect("New listener after a reload of A and a restart of B", async (node) => listens(node, 8444), false, true);
    assert.equal(deploy(limit(37), webhook("SOLACE_PROBE_ABSENT")), "reload");
    await expect("Setting that A cannot load", requestLimit, 36, 36);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
console.log("Both replicas followed every reload as documented, and no open connection was interrupted.");
