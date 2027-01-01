// Migrates one empty database with each backend's own migrator and compares the resulting schemas object by object.
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { ARTIFACTS, PG, backendBinary, backendEnv, recreateDatabase, run } from "./lib"

/** Every backend records its history in a table of its own. */
const HISTORY = /seaql_migrations|schema_migrations/

function schemaOf(backend: string) {
  const database = `solace_test_blood_schema_${backend}`
  recreateDatabase(database)
  run([backendBinary(backend), "migrate"], { env: backendEnv({ port: 1, database }), quiet: true })
  const dump = run(["podman", "exec", PG.container, "pg_dump", "-U", PG.user, "-d", database, "--schema-only", "--no-owner", "--no-privileges"], { quiet: true })
  writeFileSync(join(ARTIFACTS, `schema-${backend}.sql`), dump)
  const statements = dump
    .split("\n")
    .filter((line) => !/^(--|SET |SELECT pg_catalog|\\(un)?restrict)/.test(line))
    .join("\n")
    .split(/\n{2,}/)
    .map((statement) => statement.trim())
  return new Set(statements.filter((statement) => statement !== "" && !HISTORY.test(statement)))
}

const [rust, blood] = [schemaOf("rust"), schemaOf("blood")]
const missing = [...rust].filter((statement) => !blood.has(statement))
const extra = [...blood].filter((statement) => !rust.has(statement))
for (const statement of missing) console.log(`only Rust:  ${statement}\n`)
for (const statement of extra) console.log(`only Blood: ${statement}\n`)
console.log(`schema: ${rust.size - missing.length} of ${rust.size} statements identical, ${extra.length} only in Blood`)
process.exit(missing.length + extra.length > 0 ? 1 : 0)
