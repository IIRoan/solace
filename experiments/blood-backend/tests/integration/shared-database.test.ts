// Both backends on one database at the same time: whether an account could move from one to the other and back.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { SQL } from "bun"
import { type Backend, databaseUrl, recreateDatabase, startBackend } from "../../scripts/lib"
import { Client, World, authKey } from "../parity/harness"

const port = Number(process.env.SOLACE_PROCESS_PORT ?? 16060) + 5
const database = `solace_test_blood_shared_${port}`
const servers: Record<string, Backend> = {}
const worlds: Record<string, World> = {}

beforeAll(async () => {
  recreateDatabase(database)
  recreateDatabase(`${database}_blood`)
  const start = (kind: string, offset: number, name: string, migrate = true) => startBackend(kind, { port: port + offset, database: name, log: `shared-${kind}.log`, migrate })
  servers.rust = await start("rust", 0, database)
  // The schemas are equal (`just schema-diff`), so only Blood's own record of its files is missing here.
  await (await start("blood", 1, `${database}_blood`)).stop()
  const from = new SQL(databaseUrl(`${database}_blood`), { max: 1 })
  const to = new SQL(databaseUrl(database), { max: 1 })
  const [{ ddl }] = await from`SELECT 'CREATE TABLE schema_migrations (' || string_agg(quote_ident(attname) || ' ' || format_type(atttypid, atttypmod), ', ' ORDER BY attnum) || ')' AS ddl FROM pg_attribute WHERE attrelid = 'schema_migrations'::regclass AND attnum > 0`
  await to.unsafe(ddl)
  const [{ rows }] = await from`SELECT json_agg(m)::text AS rows FROM schema_migrations m`
  await to`INSERT INTO schema_migrations SELECT * FROM json_populate_recordset(NULL::schema_migrations, ${rows}::text::json)`
  await Promise.all([from.close(), to.close()])
  servers.blood = await start("blood", 1, database, false)
  for (const [kind, server] of Object.entries(servers)) worlds[kind] = new World(server.url, database, `shared-${kind}`, new Date())
}, 60_000)
afterAll(async () => {
  for (const world of Object.values(worlds)) await world.close()
  for (const server of Object.values(servers)) await server.stop()
})

for (const [home, away] of [["rust", "blood"], ["blood", "rust"]] as const) {
  test(`an account made on ${home} works on ${away}`, async () => {
    const [here, there] = [worlds[home], worlds[away]]
    if (!here || !there) throw new Error("the backends did not start")
    const ada = await here.account("ada")
    const category = await ada.post("/api/categories", { body: { color: "blue", encryptedName: "sealed", encryptionKeyVersion: 1 } })
    expect(category.status).toBe(200)

    // The session cookie itself, signed by the other process.
    const carried = new Client(there)
    for (const [name, value] of ada.cookies) carried.cookies.set(name, value)
    expect((await carried.get("/api/auth/get-session")).body.user.id).toBe(ada.userId)
    expect((await carried.get("/api/categories")).body).toEqual((await ada.get("/api/categories")).body)

    // The stored password hash, then a change that has to hold on the first backend too.
    const fresh = new Client(there)
    expect((await fresh.post("/api/auth/sign-in/email", { body: { email: ada.email, password: authKey("ada") } })).status).toBe(200)
    expect((await fresh.post("/api/auth/sign-in/email", { body: { email: ada.email, password: authKey("wrong") } })).status).toBe(401)
    expect((await fresh.put(`/api/categories/${category.body.id}`, { body: { color: "rose" } })).status).toBe(200)
    expect(JSON.stringify((await ada.get("/api/categories")).body)).toContain("rose")

    // Signing out on one ends the session on both.
    expect((await carried.post("/api/auth/sign-out", { body: {} })).status).toBe(200)
    expect((await ada.get("/api/categories")).status).toBe(401)
  }, 30_000)
}

for (const [home, away] of [["rust", "blood"], ["blood", "rust"]] as const) {
  test(`${away} accepts a notification preview credential minted on ${home}`, async () => {
    const [here, there] = [worlds[home], worlds[away]]
    if (!here || !there) throw new Error("the backends did not start")
    const eve = await here.account("eve")
    const token = here.id(`device-${home}`)
    expect((await eve.put("/api/push/devices", { body: { token, platform: "ios", bundleId: "onl.solace.mail", environment: "sandbox" } })).status).toBe(200)
    const grant = await eve.post("/api/push/mail-preview-authorization", { body: { token } })
    expect(grant.body.token).toStartWith("np1.")

    // 404 names a job nobody has, which only a verified credential gets to hear.
    const preview = async (credential: string) => (await new Client(there).post("/api/push/mail-preview", { headers: { authorization: `Bearer ${credential}` }, body: { notificationJobId: there.id("no such job") } })).status
    expect(await preview(grant.body.token)).toBe(404)
    expect(await preview(`${grant.body.token}x`)).toBe(401)
    expect((await eve.post("/api/auth/sign-out", { body: {} })).status).toBe(200)
    expect(await preview(grant.body.token)).toBe(401)
  }, 30_000)
}
