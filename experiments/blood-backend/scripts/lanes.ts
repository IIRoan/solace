// Both backends side by side, each on its own copy of a freshly migrated database.
import { statSync } from "node:fs"
import { World } from "../tests/parity/harness"
import { backendBinary, backendEnv, psql, recreateDatabase, run, startBackend } from "./lib"

const firstPort = Number(process.env.SOLACE_PARITY_PORT ?? 16120)

/** One database per build is migrated and kept; every lane copies it. */
function template(backend: string) {
  const prefix = `solace_test_blood_template_${backend.replace(/[^a-z0-9]+/g, "_").slice(-20)}_`
  const database = `${prefix}${Math.round(statSync(backendBinary(backend)).mtimeMs).toString(36)}`
  const known = psql("postgres", `SELECT datname FROM pg_database WHERE datname ~ '^${prefix}[a-z0-9]+$'`).split("\n").filter(Boolean)
  if (known.includes(database)) return database
  const fresh = `${prefix}new_${process.pid}`
  recreateDatabase(fresh)
  run([backendBinary(backend), "migrate"], { env: backendEnv({ port: firstPort, database: fresh }), quiet: true })
  for (const name of known) psql("postgres", `DROP DATABASE IF EXISTS ${name}`)
  try {
    psql("postgres", `ALTER DATABASE ${fresh} RENAME TO ${database}`)
  } catch {
    // Another comparison that started at the same time was first.
    psql("postgres", `DROP DATABASE ${fresh}`)
  }
  return database
}

async function open(backend: string, port: number, from: string) {
  const database = `solace_test_blood_lane_${port}`
  recreateDatabase(database, from)
  psql("postgres", `ALTER DATABASE ${database} SET synchronous_commit = off`)
  const server = await startBackend(backend, { port, database, log: `lane-${port}.log`, migrate: false })
  psql(database, `CREATE FUNCTION never_limited() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.count := 1; RETURN NEW; END $$; CREATE TRIGGER never_limited BEFORE INSERT OR UPDATE ON rate_limit FOR EACH ROW EXECUTE FUNCTION never_limited()`)
  return { database, server }
}

/** The Rust reference's side and Blood's. */
export type Lane = readonly [Awaited<ReturnType<typeof open>>, Awaited<ReturnType<typeof open>>]
export const worldsOf = (lane: Lane, scenario: string, now = new Date()) => [new World(lane[0].server.url, lane[0].database, scenario, now), new World(lane[1].server.url, lane[1].database, scenario, now)] as const

/** Works the jobs off on up to `count` lanes at once. */
export async function inLanes(backend: string, count: number, jobs: readonly ((lane: Lane) => Promise<void>)[]) {
  const queue = [...jobs]
  const templates = [template("rust"), template(backend)] as const
  await Promise.all(
    Array.from({ length: Math.min(count, jobs.length) }, async (_, index) => {
      const lane = await Promise.all([open("rust", firstPort + index * 2, templates[0]), open(backend, firstPort + index * 2 + 1, templates[1])])
      for (let job = queue.shift(); job; job = queue.shift()) await job(lane)
      await Promise.all(lane.map((side) => side.server.stop()))
    }),
  )
}
