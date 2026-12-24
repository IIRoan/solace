// `infra.ts up | down [--volumes] | status`: this experiment's own PostgreSQL, Stalwart and S3 containers.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { NETWORK, PG, PROVISION_KEY, REPO, S3, STALWART, psql, run, stalwartUrl } from "./lib"

const LABEL = "experiment=solace-blood"
/** The repository's test image when `cargo xtask test-env` already built it, else one of our own from the same Dockerfile. */
const STALWART_IMAGES = ["localhost/solace-test-stalwart:latest", "localhost/solace-blood-stalwart:latest"] as const

const succeeds = (command: string[]) => Bun.spawnSync(command, { stdout: "ignore", stderr: "ignore" }).exitCode === 0
const inspect = (name: string, format: string) => Bun.spawnSync(["podman", "container", "inspect", "-f", format, name]).stdout.toString().trim()

function start(name: string, args: string[]) {
  if (succeeds(["podman", "container", "exists", name])) {
    if (inspect(name, "{{.State.Running}}") !== "true") run(["podman", "start", name], { quiet: true })
    return
  }
  run(["podman", "run", "-d", "--name", name, "--label", LABEL, "--network", NETWORK, ...args], { quiet: true })
}

async function wait(what: string, ready: () => Promise<boolean>) {
  for (let i = 0; i < 240; i++) {
    if (await ready().catch(() => false)) return
    await Bun.sleep(500)
  }
  throw new Error(`${what} did not come up`)
}

const basic = (user: string, password: string) => ({ authorization: `Basic ${btoa(`${user}:${password}`)}` })

type Jmap = { methodResponses: [string, Record<string, never>, string][] }
async function admin(calls: unknown[]) {
  const response = await fetch(`${stalwartUrl}/jmap/`, {
    method: "POST",
    headers: { ...basic("admin", STALWART.admin), "content-type": "application/json" },
    body: JSON.stringify({ using: ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"], methodCalls: calls }),
  })
  return (await response.json()) as Jmap
}

/** The key the API provisions mailboxes with; Stalwart shows it once, so it is kept and only minted again when it stops working. */
async function provisionKey() {
  if (existsSync(PROVISION_KEY)) {
    const key = readFileSync(PROVISION_KEY, "utf8").trim()
    if ((await fetch(`${stalwartUrl}/jmap/session`, { headers: { authorization: `Bearer ${key}` } })).ok) return
  }
  const found = await admin([["x:Account/query", { filter: { name: "solace-provisioner" } }, "q"]])
  const accountId = (found.methodResponses[0]?.[1] as { ids?: string[] }).ids?.[0]
  const create = { accountId, create: { k: { description: "solace-test-provision", permissions: { "@type": "Inherit" } } } }
  const made = await admin([["x:ApiKey/set", create, "s"]])
  const secret = (made.methodResponses[0]?.[1] as { created?: { k?: { secret?: string } } }).created?.k?.secret
  if (!secret) throw new Error(`no provisioning key: ${JSON.stringify(made)}`)
  writeFileSync(PROVISION_KEY, secret, { mode: 0o600 })
}

async function up() {
  if (!succeeds(["podman", "network", "exists", NETWORK])) run(["podman", "network", "create", "--label", LABEL, NETWORK], { quiet: true })
  if (!succeeds(["podman", "volume", "exists", PG.volume])) run(["podman", "volume", "create", "--label", LABEL, PG.volume], { quiet: true })
  const built = STALWART_IMAGES.find((image) => succeeds(["podman", "image", "exists", image]))
  if (!built) run(["podman", "build", "-q", "-t", STALWART_IMAGES[1], "-f", "test-env/Dockerfile", join(REPO, "apps/stalwart")])
  start(PG.container, [
    "-p", `127.0.0.1:${PG.port}:5432`, "-v", `${PG.volume}:/var/lib/postgresql`,
    "-e", `POSTGRES_USER=${PG.user}`, "-e", `POSTGRES_PASSWORD=${PG.password}`, "-e", "POSTGRES_DB=solace_test",
    "docker.io/library/postgres:18", "-c", "max_connections=300", "-c", "shared_preload_libraries=pg_stat_statements", "-c", "fsync=off",
  ])
  start(STALWART.container, [
    "-p", `127.0.0.1:${STALWART.port}:8080`,
    "-e", `SOLACE_TEST_ADMIN_PASSWORD=${STALWART.admin}`,
    "-e", `SOLACE_TEST_PROVISIONER_PASSWORD=${STALWART.provisioner}`,
    "-e", `SOLACE_TEST_NOREPLY_PASSWORD=${STALWART.noreply}`,
    built ?? STALWART_IMAGES[1],
  ])
  start(S3.container, ["-p", `127.0.0.1:${S3.port}:9090`, "-e", `COM_ADOBE_TESTING_S3MOCK_STORE_INITIAL_BUCKETS=${S3.bucket}`, "docker.io/adobe/s3mock:4.10.0"])
  await Promise.all([
    wait("PostgreSQL", async () => psql("solace_test", "SELECT 1") === "1"),
    wait("Stalwart", async () => (await fetch(`${stalwartUrl}/jmap/session`, { headers: basic("solace-provisioner@solace.test", STALWART.provisioner) })).ok),
    wait("S3", async () => (await fetch(`http://127.0.0.1:${S3.port}/${S3.bucket}`)).ok),
  ])
  await provisionKey()
  console.log(`up: postgres 127.0.0.1:${PG.port}, stalwart ${stalwartUrl}, s3 http://127.0.0.1:${S3.port}`)
}

/** Touches only containers that carry the experiment's label. */
function down(volumes: boolean) {
  for (const { container } of [PG, STALWART, S3]) {
    if (!succeeds(["podman", "container", "exists", container])) continue
    if (inspect(container, '{{index .Config.Labels "experiment"}}') !== "solace-blood") throw new Error(`${container} is not this experiment's`)
    run(["podman", "rm", "-f", "-v", container], { quiet: true })
  }
  if (succeeds(["podman", "network", "exists", NETWORK])) run(["podman", "network", "rm", NETWORK], { quiet: true })
  if (volumes && succeeds(["podman", "volume", "exists", PG.volume])) run(["podman", "volume", "rm", PG.volume], { quiet: true })
  console.log(volumes ? "down: containers, network and data removed" : "down: containers and network removed; the database volume is kept")
}

const [command, flag] = process.argv.slice(2)
if (command === "up") await up()
else if (command === "down") down(flag === "--volumes")
else if (command === "status") run(["podman", "ps", "-a", "--filter", `label=${LABEL}`, "--format", "{{.Names}} {{.Status}} {{.Ports}}"])
else throw new Error("usage: infra.ts up | down [--volumes] | status")
