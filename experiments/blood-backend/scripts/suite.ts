// Runs the existing black-box Rust API suite, unchanged, against a backend this script starts on its own database.
// usage: suite.ts [--backend blood|blood-release|rust] [--production] [--port 16011] [--json file] [--no-build] [filter …]
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { LOCAL, PROVISION_KEY, REPO, RUST_TARGET, S3, SECRETS, STALWART, databaseUrl, recreateDatabase, run, stalwartUrl, startBackend } from "./lib"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    backend: { type: "string", default: "blood" },
    production: { type: "boolean", default: false },
    port: { type: "string", default: process.env.SOLACE_SUITE_PORT ?? "16011" },
    json: { type: "string" },
    threads: { type: "string", default: "8" },
    "no-build": { type: "boolean", default: false },
    verbose: { type: "boolean", default: false },
  },
})

/** The newest compiled `api` test binary of `crates/solace-api-tests`, wherever this Cargo version puts it. */
function suiteBinary() {
  const found = ["debug/deps/api-*", "debug/build/solace-api-tests/*/out/api-*"]
    .flatMap((pattern) => [...new Bun.Glob(pattern).scanSync({ cwd: RUST_TARGET, onlyFiles: true })])
    .filter((path) => /\/api-[0-9a-f]+$/.test(path))
    .map((path) => join(RUST_TARGET, path))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  if (!found[0]) throw new Error("the API suite is not built; run `just reference`")
  return found[0]
}

if (values.backend === "blood" && !values["no-build"]) run(["bun", "scripts/build.ts", "dev"])
const port = Number(values.port)
const database = `solace_test_blood_suite_${port}`
recreateDatabase(database)
const backend = await startBackend(values.backend, { port, database, production: values.production, log: `suite-${port}.log` })
// The suite would mint a provisioning key of its own, and at Stalwart's limit of five that revokes the one every backend here runs with.
const keys = join(LOCAL, "suite-data/solace-test-tools/provision-keys")
mkdirSync(keys, { recursive: true })
copyFileSync(PROVISION_KEY, join(keys, `127_0_0_1_${STALWART.port}`))
const binary = suiteBinary()
const options = {
  cwd: join(REPO, "crates/solace-api-tests"),
  env: {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    XDG_DATA_HOME: join(LOCAL, "suite-data"),
    API_BASE_URL: `http://localhost:${port}`,
    TEST_DATABASE_URL: databaseUrl(database).replace("?sslmode=disable", ""),
    TEST_BACKEND_MODE: values.production ? "production" : "development",
    TEST_STALWART_URL: stalwartUrl,
    TEST_STALWART_ADMIN_PASSWORD: STALWART.admin,
    TEST_STALWART_PROVISIONER_PASSWORD: STALWART.provisioner,
    TEST_STALWART_NOREPLY_PASSWORD: STALWART.noreply,
    TEST_BETTER_AUTH_SECRET: SECRETS.auth,
    TEST_MAIL_BRIDGE_HMAC_KEY: SECRETS.bridge,
    TEST_STALWART_WEBHOOK_SECRET: SECRETS.webhook,
    TEST_AVATAR_BUCKET_ENDPOINT: `http://127.0.0.1:${S3.port}`,
    RUST_BACKTRACE: "0",
  },
} as const

/** Tests that count every lock waiter of their database, which here serves the whole suite, so nothing may run beside them. */
const alone = readFileSync(join(REPO, "crates/solace-api-tests/tests/api/recovery_kit.rs"), "utf8")
  .split("#[tokio::test]")
  .filter((test) => /wait_for_database_waiters\(&app/.test(test))
  .map((test) => `recovery_kit::${/async fn (\w+)/.exec(test)?.[1]}`)

async function suite(...args: string[]) {
  const child = Bun.spawn([binary, ...args], { ...options, stdout: "pipe", stderr: "pipe" })
  const [output, errors] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
  await child.exited
  return { output, errors }
}

const chosen = (await suite("--list", ...positionals)).output.matchAll(/^(\S+): test$/gm).map(([, name = ""]) => name).toArray()
const together = await suite("--test-threads", values.threads, ...alone.flatMap((name) => ["--skip", name]), ...positionals)
const apart = chosen.some((name) => alone.includes(name)) ? await suite("--test-threads", "1", "--exact", ...chosen.filter((name) => alone.includes(name))) : { output: "", errors: "" }
const output = together.output + apart.output
const errors = together.errors + apart.errors
const code = await backend.stop()
const log = join(LOCAL, "logs", `suite-${port}.txt`)
writeFileSync(log, output + errors)

const results = [...output.matchAll(/^test (\S+)(?: - should panic)? \.\.\. (ok|FAILED|ignored)/gm)].map(([, name, status]) => ({ name: name ?? "", status: status ?? "" }))
const failed = results.filter((r) => r.status === "FAILED")
if (values.json) writeFileSync(values.json, `${JSON.stringify({ backend: values.backend, production: values.production, results }, null, 1)}\n`)
if (values.verbose) {
  const details = [together, apart].map((part) => part.output.split("\nfailures:\n")[1] ?? "").join("\n")
  console.log(details.slice(0, 24_000))
}
for (const { name } of failed) console.log(`FAILED ${name}`)
console.log(`${values.backend}${values.production ? " (production)" : ""}: ${results.filter((r) => r.status === "ok").length} passed, ${failed.length} failed of ${results.length}; the server exited with ${code}; details in ${log}`)
process.exit(failed.length > 0 || results.length === 0 ? 1 : 0)
