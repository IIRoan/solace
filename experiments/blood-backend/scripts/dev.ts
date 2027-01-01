// `dev.ts migrate | seed | serve`: the development database and server on http://localhost:16001.
import { World } from "../tests/parity/harness"
import { backendBinary, backendEnv, psql, recreateDatabase, run, startBackend } from "./lib"

const database = "solace_test_blood"
const options = { port: 16001, database }
const env = backendEnv(options)

function migrate() {
  if (psql("solace_test", `SELECT 1 FROM pg_database WHERE datname = '${database}'`) !== "1") recreateDatabase(database)
  run([backendBinary("blood"), "migrate"], { env })
}

/** Two synthetic accounts made through the API itself, one with a calendar and a category; on its own port, so `just dev` may be running. */
async function seed() {
  const server = await startBackend("blood", { ...options, port: 16002, log: "seed.log", migrate: false })
  try {
    const world = new World(server.url, database, `seed-${Date.now()}`, new Date())
    const ada = await world.account("ada")
    await world.account("bob")
    const calendars = await ada.post("/api/calendars/defaults", { body: { calendars: [{ encryptedName: "sealed-personal", color: "blue", encryptionKeyVersion: 1 }] } })
    const category = await ada.post("/api/categories", { body: { color: "rose", encryptedName: "sealed-work", encryptionKeyVersion: 1 } })
    console.log(`seeded ada (${ada.email}): calendars ${calendars.status}, category ${category.status}`)
    console.log(`cookie: ${[...ada.cookies].map(([name, value]) => `${name}=${value}`).join("; ")}`)
    await world.close()
  } finally {
    await server.stop()
  }
}

const command = process.argv[2]
if (command === "migrate") migrate()
else if (command === "seed") await seed()
else if (command === "serve") process.exit(Bun.spawnSync([backendBinary("blood"), "serve"], { env: { ...process.env, ...env }, stdout: "inherit", stderr: "inherit" }).exitCode ?? 1)
else throw new Error("usage: dev.ts migrate | seed | serve")
