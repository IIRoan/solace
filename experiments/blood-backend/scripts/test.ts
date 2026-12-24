// Runs every Blood test: pure ones directly, the database ones on a scratch database of their own.
import { databaseUrl, recreateDatabase } from "./lib"
import { blood } from "./blood"

const database = `solace_test_blood_unit_${process.env.SOLACE_SUITE_PORT ?? 16011}`
recreateDatabase(database)
process.env.TEST_DATABASE_URL = databaseUrl(database)
process.exit(blood(["test", ...(process.argv.length > 2 ? process.argv.slice(2) : ["."])]))
