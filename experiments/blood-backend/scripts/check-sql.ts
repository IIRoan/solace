// Prepares every SQL statement of the Blood sources against a migrated database, because the compiler reads SQL as text and misses a wrong table, column or type.
// usage: check-sql.ts [database]; run by test.ts on the scratch database its tests migrated. Exits 1 on a statement PostgreSQL refuses.
import { Glob, SQL } from "bun"
import { dirname, join } from "node:path"
import { ROOT, databaseUrl, textOf } from "./lib"

const STATEMENT = /^(SELECT|INSERT|UPDATE|DELETE|WITH)\b/
const LITERAL = /\bsql(?:"""([\s\S]*?)"""|"((?:\$\{(?:[^{}]|\{[^{}]*\})*\}|\$(?!\{)|[^"\\$]|\\.)*)")/g
const HOLE = /\$\{((?:[^{}]|\{[^{}]*\})*)\}|\$(\w+)/g
const CONSTANT = /const (\w+): str = (?:"""([\s\S]*?)"""|"((?:[^"\\]|\\.)*)")/g
const plain = (text: string) => text.replaceAll('\\"', '"').replaceAll("$$", "$")

const sources = [...new Glob("src/**/*.blood").scanSync(ROOT)].filter((path) => !path.endsWith("_tests.blood")).sort()
const files = sources.map((path) => ({ path, text: textOf(join(ROOT, path)) ?? "" }))
/** A constant is found in its own folder, which is its namespace. */
const constants = new Map(files.flatMap(({ path, text }) => [...text.matchAll(CONSTANT)].map((m) => [`${dirname(path)} ${m[1]}`, plain(m[2] ?? m[3] ?? "")] as const)))

interface Statement { at: string; sql: string; composed: boolean }
function statementsOf({ path, text }: (typeof files)[number]): Statement[] {
  return [...text.matchAll(LITERAL)].flatMap((found) => {
    const raw = plain((found[1] ?? found[2] ?? "").trim())
    if (!STATEMENT.test(raw)) return []
    let [parameters, composed] = [0, false]
    const sql = raw.replace(HOLE, (whole, long: string | undefined, short: string | undefined) => {
      const hole = long ?? short ?? ""
      if (/^\d+$/.test(hole)) return whole
      const [, fragment] = /^sql\.frag\((\w+)\)$/.exec(hole) ?? []
      const known = fragment && constants.get(`${dirname(path)} ${fragment}`)
      if (known) return known
      const [, column] = /^sql\.in_list\(sql\.frag\("([^"]+)"\)/.exec(hole) ?? []
      if (column) return `${column} IN (NULL)`
      if (hole.startsWith("sql.list(")) return "(NULL)"
      if (hole.startsWith("sql.")) composed = true
      return `$${++parameters}`
    })
    return [{ at: `${path}:${text.slice(0, found.index).split("\n").length}`, sql, composed }]
  })
}

/** Refusals that name something the schema does not have, or a value it cannot hold there. */
const WRONG = new Set(["42703", "42P01", "42883", "42804", "42702", "42601", "42803", "42P10"])

export async function checkSql(database: string) {
  const db = new SQL(databaseUrl(database), { max: 1 })
  const [wrong, composed]: [string[], string[]] = [[], []]
  let checked = 0
  for (const { at, sql, composed: open } of files.flatMap(statementsOf)) {
    const refusal = await db.unsafe(`PREPARE checked AS ${sql}`).then(() => undefined, (error: { errno?: string; message: string }) => error)
    if (!refusal) await db.unsafe("DEALLOCATE checked")
    // A hole that holds a piece of SQL instead of a value cannot be read here; the tests run those.
    if (open || (refusal?.errno === "42601" && /\$\d/.test(refusal.message))) composed.push(at)
    else if (refusal && WRONG.has(refusal.errno ?? "")) wrong.push(`${at}: ${refusal.message}`)
    else checked++
  }
  await db.close()
  for (const line of wrong) console.log(line)
  console.log(`sql: ${checked} statements fit the schema, ${wrong.length} do not, ${composed.length} are put together at run time and left to the tests`)
  return { checked, wrong, composed }
}

if (import.meta.main) {
  const { wrong, composed } = await checkSql(process.argv[2] ?? "solace_test_blood_unit_16011")
  if (process.env.VERBOSE) console.log(composed.join("\n"))
  process.exit(wrong.length ? 1 : 0)
}
