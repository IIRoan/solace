// Counts what the Rust reference and the Blood backend consist of, straight from their sources; prints JSON and writes generated/inventory.json.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { basename, join, relative } from "node:path"
import { ARTIFACTS, LOCAL, REPO, ROOT, run } from "./lib"

export function filesIn(dir: string, keep: (path: string) => boolean): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (/^(\.|node_modules$|target$)/.test(name)) return []
    return statSync(path).isDirectory() ? filesIn(path, keep) : keep(path) ? [path] : []
  })
}

/** Lines that are neither blank nor only a comment; Rust's inline test modules end a file's production code. */
function code(path: string, { withoutTests = false } = {}) {
  let text = readFileSync(path, "utf8")
  if (withoutTests && path.endsWith(".rs")) text = text.split(/\n#\[cfg\(test\)\]\s*\n(?:#\[[^\n]*\]\s*\n)*mod \w+ \{/)[0] ?? text
  return text.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("//"))
}
const lines = (path: string, options = {}) => code(path, options).length
/** Lines, and characters without indentation, because Blood's lines here run wider than rustfmt's hundred columns. */
const total = (paths: string[], options = {}) => {
  const all = paths.flatMap((path) => code(path, options))
  return { files: paths.length, lines: all.length, kilobytes: Math.round(all.reduce((sum, line) => sum + line.length, 0) / 1000) }
}

export interface Route { method: string; path: string }

/** Rust routes outside the OpenAPI document, from the routers' `.route("…", method(…))` calls. */
function hiddenRoutes(): Route[] {
  const sources = filesIn(join(REPO, "apps/backend/src"), (p) => p.endsWith(".rs"))
  return sources.flatMap((path) => {
    const production = readFileSync(path, "utf8").split(/\n#\[cfg\(test\)\]\s*\n/)[0] ?? ""
    return [...production.matchAll(/\.route\(\s*"([^"]+)",\s*(get|post|put|patch|delete|any)\(/g)].map(([, route = "", method = ""]) => ({ method: method.toUpperCase(), path: route }))
  })
}

/** The same domain in both: Rust's module with its DTOs, Blood's module with its contract. */
function domains() {
  const [rust, dtos, blood] = [join(REPO, "apps/backend/src"), join(REPO, "crates/solace-api-types/src"), join(ROOT, "src/modules")]
  const of = (root: string, name: string, extension: string) => [...filesIn(join(root, name), (p) => p.endsWith(extension)), ...(existsSync(join(root, name + extension)) ? [join(root, name + extension)] : [])].filter((p) => !p.endsWith("_tests.blood") && !p.endsWith("/tests.rs"))
  return readdirSync(blood).map((entry) => entry.replace(".blood", "")).filter((name) => of(rust, name, ".rs").length > 0).map((name) => ({ name, rust: total([...of(rust, name, ".rs"), ...of(dtos, name, ".rs")], { withoutTests: true }), blood: total(of(blood, name, ".blood")) }))
}

export function inventory() {
  const document = JSON.parse(readFileSync(join(REPO, "packages/api-contracts/openapi.json"), "utf8"))
  const documented: (Route & { id: string; tag: string })[] = Object.entries(document.paths as Record<string, Record<string, any>>).flatMap(([path, item]) =>
    Object.entries(item).map(([method, o]) => ({ method: method.toUpperCase(), path, id: o.operationId as string, tag: o.tags?.[0] as string })),
  )
  const rust = join(REPO, "apps/backend")
  const suite = filesIn(join(REPO, "crates/solace-api-tests/tests/api"), (p) => p.endsWith(".rs"))
  const modules = Object.fromEntries(suite.map((p) => [relative(join(REPO, "crates/solace-api-tests/tests/api"), p).replace(/\.rs$/, ""), (readFileSync(p, "utf8").match(/#\[tokio::test/g) ?? []).length]))
  const schema = join(ARTIFACTS, "schema-rust.sql")
  const dump = existsSync(schema) ? readFileSync(schema, "utf8") : ""
  const objects = (pattern: RegExp) => (dump.match(pattern) ?? []).length
  const blood = (dir: string) => filesIn(join(ROOT, dir), (p) => p.endsWith(".blood"))
  const isTest = (p: string) => basename(p).endsWith("_tests.blood")
  const own = [...blood("src"), ...blood("packages")]
  const jobs = [...(readFileSync(join(rust, "src/main.rs"), "utf8").split("fn start_jobs")[1]?.split("\n}\n")[0] ?? "").matchAll(/(\w+(?:::\w+)*)::(start\w*)\(/g)].map(([, module, name]) => `${module}::${name}`)
  return {
    rust: {
      documentedOperations: documented.length,
      documentedPaths: Object.keys(document.paths).length,
      componentSchemas: Object.keys(document.components.schemas).length,
      hiddenRoutes: hiddenRoutes(),
      tables: objects(/^CREATE TABLE /gm) - 1,
      indexes: objects(/^CREATE (UNIQUE )?INDEX /gm),
      foreignKeys: objects(/FOREIGN KEY/g),
      enums: objects(/^CREATE TYPE .* AS ENUM/gm),
      triggers: objects(/^CREATE TRIGGER /gm),
      migrations: filesIn(join(rust, "src/db/migrations"), (p) => /\/m\d+_/.test(p) && p.endsWith(".rs")).length,
      jobs,
      retentionRules: (readFileSync(join(REPO, "apps/notifications/src/retention.rs"), "utf8").split("pub fn rules")[1]?.split("\n}\n")[0]?.match(/batch_delete\(|Rule \{/g) ?? []).length,
      suiteTests: Object.values(modules).reduce((a, b) => a + b, 0),
      suiteModules: modules,
      backend: total(filesIn(join(rust, "src"), (p) => p.endsWith(".rs") && !p.includes("/db/entities/")), { withoutTests: true }),
      entities: total(filesIn(join(rust, "src/db/entities"), (p) => p.endsWith(".rs"))),
      dtos: total(filesIn(join(REPO, "crates/solace-api-types/src"), (p) => p.endsWith(".rs")), { withoutTests: true }),
      notifications: total(filesIn(join(REPO, "apps/notifications/src"), (p) => p.endsWith(".rs")), { withoutTests: true }),
    },
    blood: {
      backend: total(blood("src").filter((p) => !isTest(p))),
      packages: total(blood("packages").filter((p) => !isTest(p))),
      tests: total(own.filter(isTest)),
      native: total(filesIn(join(ROOT, "packages/native/rust/src"), (p) => p.endsWith(".rs")), { withoutTests: true }),
      migrations: total(filesIn(join(ROOT, "migrations"), (p) => p.endsWith(".sql"))),
      scripts: total([...filesIn(join(ROOT, "scripts"), (p) => p.endsWith(".ts")), ...filesIn(join(ROOT, "tests"), (p) => p.endsWith(".ts"))]),
      largestFile: own.map((p) => ({ file: relative(ROOT, p), lines: lines(p) })).sort((a, b) => b.lines - a.lines)[0],
    },
    domains: domains(),
    documented,
  }
}

/** Every route the Blood binary serves, hidden ones included. */
export function bloodRoutes(binary = join(ARTIFACTS, "solace-dev")): Route[] {
  return run([binary, "routes"], { quiet: true })
    .split("\n")
    .filter(Boolean)
    .map((line) => ({ method: line.split(" ")[0] ?? "", path: line.split(" ")[1] ?? "" }))
}

/** The crates that end up in a build, each version once. */
const crates = (cwd: string, env: Record<string, string>, ...args: string[]) => new Set(run(["cargo", "tree", "--locked", "--offline", "-e", "normal", "--prefix", "none", ...args], { quiet: true, cwd, env }).split("\n").filter(Boolean).map((line) => line.replace(/ \(.*/, ""))).size

if (import.meta.main) {
  const dependencies = {
    rustCrates: crates(REPO, {}, "-p", "solace-server"),
    bloodPackages: readFileSync(join(ROOT, "package.lock"), "utf8").match(/LockedDep \{/g)?.length,
    cratesBehindFfi: crates(join(ROOT, "packages/native/rust"), { CARGO_HOME: join(LOCAL, "cache/cargo-home") }),
  }
  const found = { ...inventory(), dependencies }
  writeFileSync(join(ROOT, "generated/inventory.json"), `${JSON.stringify(found, null, 1)}\n`)
  const { documented: _, ...summary } = found
  console.log(JSON.stringify(summary, null, 1))
}
