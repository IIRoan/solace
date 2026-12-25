// Compares the OpenAPI document generated from the Blood definitions with the repository's, operation by operation and schema by schema.
// usage: contract-diff.ts [--json] [--types] [--no-generate] ; `--types` also writes the TypeScript types; exits 1 while anything differs. Order of keys and of `required` never counts.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ARTIFACTS, LOCAL, REPO, ROOT, run } from "./lib"

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type Obj = { [key: string]: Json }
const obj = (value: Json | undefined): Obj => (value && typeof value === "object" && !Array.isArray(value) ? value : {})

/** `required` and type lists are sets, so they are sorted before comparing. */
function normal(value: Json, key = ""): Json {
  if (Array.isArray(value)) {
    const items = value.map((item) => normal(item))
    return key === "required" || key === "type" ? items.sort((a, b) => String(a).localeCompare(String(b))) : items
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((name) => [name, normal(value[name] ?? null, name)]))
  }
  return value
}

/** The paths at which two documents differ. */
function differences(expected: Json, actual: Json, at = ""): string[] {
  if (JSON.stringify(expected) === JSON.stringify(actual)) return []
  const left = obj(expected)
  const right = obj(actual)
  if (Object.keys(left).length > 0 && Object.keys(right).length > 0) {
    return [...new Set([...Object.keys(left), ...Object.keys(right)])].flatMap((key) => {
      if (!(key in right)) return [`${at}/${key}: missing`]
      if (!(key in left)) return [`${at}/${key}: not in the reference`]
      return differences(left[key] ?? null, right[key] ?? null, `${at}/${key}`)
    })
  }
  return [`${at}: expected ${JSON.stringify(expected)?.slice(0, 160)}, got ${JSON.stringify(actual)?.slice(0, 160)}`]
}

export function compareContracts() {
  const reference = JSON.parse(readFileSync(join(REPO, "packages/api-contracts/openapi.json"), "utf8")) as Obj
  const generated = JSON.parse(readFileSync(join(ROOT, "generated/openapi.json"), "utf8")) as Obj
  const operations = (document: Obj) =>
    new Map(
      Object.entries(obj(document.paths)).flatMap(([path, item]) =>
        Object.entries(obj(item)).map(([method, operation]) => [`${method.toUpperCase()} ${path}`, normal(operation)] as const),
      ),
    )
  const [expected, actual] = [operations(reference), operations(generated)]
  const entries = [...expected].map(([name, operation]) => {
    const mine = actual.get(name)
    return { name, operationId: String(obj(operation).operationId ?? ""), implemented: mine !== undefined, differences: mine === undefined ? [] : differences(operation, mine) }
  })
  const schemas = obj(obj(reference.components).schemas)
  const mine = obj(obj(generated.components).schemas)
  const components = Object.keys(schemas).map((name) => ({
    name,
    implemented: name in mine,
    differences: name in mine ? differences(normal(schemas[name] ?? null), normal(mine[name] ?? null)) : [],
  }))
  return {
    operations: entries,
    components,
    extraOperations: [...actual.keys()].filter((name) => !expected.has(name)),
    extraComponents: Object.keys(mine).filter((name) => !(name in schemas)),
    info: differences(normal(reference.info ?? null), normal(generated.info ?? null), "/info"),
  }
}

/** The generator `packages/api-contracts` uses, in the same version, installed under .local. */
function generateTypes() {
  const dir = join(LOCAL, "tools/openapi")
  const bin = join(dir, "node_modules/.bin/openapi-typescript")
  if (!existsSync(bin)) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "package.json"), '{ "private": true, "dependencies": { "openapi-typescript": "7.13.0", "typescript": "5.9.3" } }\n')
    run(["bun", "install", "--ignore-scripts"], { cwd: dir, env: { BUN_INSTALL_CACHE_DIR: join(LOCAL, "cache/bun") } })
  }
  const types = (source: string, target: string) => run(["bun", "--bun", bin, source, "--output", target], { quiet: true })
  types(join(ROOT, "generated/openapi.json"), join(ROOT, "generated/schema.ts"))
  // The generator keeps the document's order, so both documents are put in one order before comparing.
  const [expected, actual] = [join(REPO, "packages/api-contracts/openapi.json"), join(ROOT, "generated/openapi.json")].map((source, index) => {
    const ordered = join(ARTIFACTS, `openapi-ordered-${index}.json`)
    writeFileSync(ordered, JSON.stringify(normal(JSON.parse(readFileSync(source, "utf8")) as Json)))
    types(ordered, ordered.replace(".json", ".ts"))
    return readFileSync(ordered.replace(".json", ".ts"), "utf8")
  })
  console.log(`TypeScript types: ${expected === actual ? "identical to" : "different from"} the ones generated from the reference document`)
}

/** Writes the document the binary prints. */
export function generateContract(binary = join(ARTIFACTS, "solace-dev")) {
  mkdirSync(join(ROOT, "generated"), { recursive: true })
  const document = JSON.parse(run([binary, "openapi"], { quiet: true })) as Json
  writeFileSync(join(ROOT, "generated/openapi.json"), `${JSON.stringify(document, null, 2)}\n`)
}

if (import.meta.main) {
  if (!process.argv.includes("--no-generate")) generateContract()
  if (process.argv.includes("--types")) generateTypes()
  const result = compareContracts()
  const same = <T extends { implemented: boolean; differences: string[] }>(items: T[]) => items.filter((item) => item.implemented && item.differences.length === 0).length
  if (process.argv.includes("--json")) console.log(JSON.stringify(result, null, 1))
  else {
    for (const item of [...result.operations, ...result.components]) {
      if (!item.implemented) console.log(`missing    ${item.name}`)
      for (const line of item.differences) console.log(`different  ${item.name} ${line}`)
    }
    for (const name of [...result.extraOperations, ...result.extraComponents]) console.log(`extra      ${name}`)
    for (const line of result.info) console.log(`different  ${line}`)
    console.log(
      `operations: ${same(result.operations)} of ${result.operations.length} identical, ${result.operations.filter((o) => o.implemented).length} present; ` +
        `schemas: ${same(result.components)} of ${result.components.length} identical, ${result.components.filter((c) => c.implemented).length} present`,
    )
  }
  const clean = same(result.operations) === result.operations.length && same(result.components) === result.components.length
  process.exit(clean && result.extraOperations.length + result.extraComponents.length + result.info.length === 0 ? 0 : 1)
}
