// Runs every Blood test: pure ones directly, the database ones on a scratch database of their own; then checks every SQL statement against it.
import { databaseUrl, recreateDatabase } from "./lib"
import { blood } from "./blood"
import { checkSql } from "./check-sql"

const database = `solace_test_blood_unit_${process.env.SOLACE_SUITE_PORT ?? 16011}`
recreateDatabase(database)
process.env.TEST_DATABASE_URL = databaseUrl(database)
const some = process.argv.slice(2)
const code = blood(["test", ...(some.length ? some : ["."])])
const { wrong } = some.length ? { wrong: [] } : await checkSql(database)
process.exit(code || (wrong.length ? 1 : 0))
