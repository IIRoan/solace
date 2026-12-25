// Paths, the synthetic environment and process helpers every script shares.
import { mkdirSync, openSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

export const ROOT = resolve(import.meta.dir, "..")
export const REPO = process.env.SOLACE_REPO ?? resolve(ROOT, "../..")
export const LOCAL = join(ROOT, ".local")
export const ARTIFACTS = join(LOCAL, "artifacts")
export const RUST_TARGET = process.env.RUST_TARGET_DIR ?? join(LOCAL, "cache/rust-target")

export const PG = { container: "solace-blood-pg", volume: "solace-blood-pg", port: 56432, user: "solace_test", password: "solace-test-blood-pg" }
export const STALWART = {
  container: "solace-blood-stalwart",
  port: 58180,
  admin: "solace-test-blood-admin",
  provisioner: "solace-test-blood-provisioner",
  noreply: "solace-test-blood-noreply",
}
export const S3 = { container: "solace-blood-s3", port: 59100, bucket: "solace-test-avatars" }
export const NETWORK = "solace-blood-net"
export const PROVISION_KEY = process.env.SOLACE_PROVISION_KEY_FILE ?? join(LOCAL, "stalwart-provision-key")

export const SECRETS = {
  auth: "solace-test-blood-auth-secret-0123456789",
  bridge: "solace-test-blood-bridge-key",
  webhook: "solace-test-blood-webhook",
  adminGate: "solace-test-blood-admin-gate-key-000001",
}
/** The one account the admin gate of a backend under test lets through. */
export const ADMIN_OWNER = "solace-test-admin-owner"

export const databaseUrl = (database: string) => `postgres://${PG.user}:${PG.password}@127.0.0.1:${PG.port}/${database}?sslmode=disable`
export const stalwartUrl = `http://127.0.0.1:${STALWART.port}`

/** A file's text, or nothing when it is not there. */
export function textOf(path: string) {
  try {
    return readFileSync(path, "utf8")
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    throw error
  }
}

/** Runs a command, inheriting output, and throws when it fails. */
export function run(command: string[], options: { env?: Record<string, string>; cwd?: string; quiet?: boolean } = {}) {
  const result = Bun.spawnSync(command, {
    cwd: options.cwd ?? ROOT,
    env: { ...process.env, ...options.env },
    stdout: options.quiet ? "pipe" : "inherit",
    stderr: options.quiet ? "pipe" : "inherit",
  })
  if (result.exitCode !== 0) {
    const detail = options.quiet ? `\n${result.stderr?.toString() ?? ""}` : ""
    throw new Error(`${command.slice(0, 3).join(" ")} failed with ${result.exitCode}${detail}`)
  }
  return result.stdout?.toString() ?? ""
}

export function psql(database: string, sql: string) {
  return run(["podman", "exec", PG.container, "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", PG.user, "-d", database, "-c", sql], { quiet: true }).trim()
}

/** Only databases this experiment names are ever dropped. */
export function recreateDatabase(name: string, template?: string) {
  if (!/^solace_test_blood[a-z0-9_]*$/.test(name)) throw new Error(`refusing to recreate ${name}`)
  psql("solace_test", `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
  psql("solace_test", `CREATE DATABASE ${name}${template ? ` TEMPLATE ${template}` : ""}`)
}

/** What a backend under test runs with, the same for Blood and Rust. */
export function backendEnv(options: { port: number; database: string; production?: boolean }): Record<string, string> {
  const production = options.production ?? false
  return {
    NODE_ENV: production ? "production" : "development",
    PORT: String(options.port),
    // Both return freed memory only when told to: the first is what the reference's Dockerfile sets, the others keep Blood's runtime from raising glibc's limits to 64 and 32 MiB.
    _RJEM_MALLOC_CONF: "background_thread:true",
    MALLOC_TRIM_THRESHOLD_: "1000000",
    MALLOC_MMAP_THRESHOLD_: "262144",
    BACKEND_URL: production ? "https://api.solace.test" : `http://localhost:${options.port}`,
    FRONTEND_URL: production ? "https://solace.test" : "http://localhost:4100",
    PASSKEY_ORIGIN: production ? "https://solace.test" : "http://localhost:4100",
    DATABASE_URL: databaseUrl(options.database),
    BETTER_AUTH_SECRET: SECRETS.auth,
    MAIL_BRIDGE_HMAC_KEY: SECRETS.bridge,
    STALWART_WEBHOOK_SECRET: SECRETS.webhook,
    STALWART_BASE_URL: stalwartUrl,
    STALWART_JMAP_URL: stalwartUrl,
    STALWART_DEFAULT_DOMAIN: "solace.test",
    STALWART_PROVISION_TOKEN: textOf(PROVISION_KEY)?.trim() ?? "solace-test-unset",
    STALWART_ADMIN_TOKEN: "",
    STALWART_ADMIN_USER_IDS: ADMIN_OWNER,
    STALWART_ADMIN_GATE_KEY: SECRETS.adminGate,
    STALWART_GATE_KEY: "",
    STALWART_JMAP_USERNAME: "noreply@solace.test",
    STALWART_JMAP_PASSWORD: STALWART.noreply,
    STALWART_WEBHOOK_URL: `http://host.containers.internal:${options.port}/api/internal/stalwart/webhook`,
    EMAIL_FROM: "noreply@solace.test",
    EMAIL_FROM_NAME: "Solace Test",
    AVATAR_BUCKET: S3.bucket,
    AVATAR_BUCKET_ENDPOINT: `http://127.0.0.1:${S3.port}`,
    AVATAR_BUCKET_REGION: "us-east-1",
    AVATAR_BUCKET_ACCESS_KEY_ID: "solace-test-s3",
    AVATAR_BUCKET_SECRET_ACCESS_KEY: "solace-test-s3-secret",
    MIGRATIONS_DIR: join(ROOT, "migrations"),
    RUST_LOG: "warn",
  }
}

// A script that is told to stop takes its servers with it.
process.on("SIGTERM", () => process.exit(143))

/** The binary of `rust`, `blood` (development build), `blood-release`, or the path of another build. */
export function backendBinary(backend: string) {
  if (backend.includes("/")) return backend
  if (backend === "rust") return join(RUST_TARGET, "release/solace-server")
  return join(ARTIFACTS, backend === "blood-release" ? "solace" : "solace-dev")
}

export interface Backend {
  readonly url: string
  readonly pid: number
  stop(): Promise<number>
}

/** Migrates `database` with the backend's own migrator, serves it and waits until it answers. */
export async function startBackend(backend: string, options: { port: number; database: string; production?: boolean; log: string; migrate?: boolean; prefix?: string[]; env?: Record<string, string> }): Promise<Backend> {
  const env = { ...backendEnv(options), ...options.env }
  const binary = backendBinary(backend)
  const clean = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" }
  if (options.migrate ?? true) {
    const migrated = Bun.spawnSync([binary, "migrate"], { env: { ...clean, ...env }, stdout: "pipe", stderr: "pipe" })
    if (migrated.exitCode !== 0) throw new Error(`migrating failed: ${migrated.stderr}${migrated.stdout}`)
  }
  const taken = await fetch(`http://127.0.0.1:${options.port}/api/health`).then(() => true, () => false)
  if (taken) throw new Error(`port ${options.port} is already in use`)
  mkdirSync(join(LOCAL, "logs"), { recursive: true })
  const log = openSync(join(LOCAL, "logs", options.log), "w")
  // `systemd-run --user` finds its manager through these.
  const session = options.prefix ? { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? "", DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS ?? "" } : {}
  const child = Bun.spawn([...(options.prefix ?? []), binary, "serve"], { env: { ...clean, ...session, ...env }, stdout: log, stderr: log })
  process.on("exit", () => child.kill("SIGKILL"))
  const url = `http://localhost:${options.port}`
  for (let i = 0; i < 400; i++) {
    if (child.exitCode !== null) throw new Error(`${backend} stopped at start; see .local/logs/${options.log}`)
    if (await fetch(`${url}/api/health`).then((r) => r.ok, () => false)) {
      return {
        url,
        pid: child.pid,
        stop: async () => {
          child.kill("SIGTERM")
          return await child.exited
        },
      }
    }
    await Bun.sleep(25)
  }
  child.kill("SIGKILL")
  throw new Error(`${backend} did not answer`)
}
