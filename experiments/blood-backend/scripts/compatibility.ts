// Writes docs/compatibility.md from the repository inventory, the routes the Blood binary serves, the contract comparison and the saved suite and parity results.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { CAPABILITIES, MOCKED, PARTIAL } from "../tests/capabilities"
import { compareContracts } from "./contract-diff"
import { bloodRoutes, filesIn, inventory } from "./inventory"
import { REPO, ROOT } from "./lib"

const RESULTS = join(ROOT, "generated/results")
const load = (name: string) => (existsSync(join(RESULTS, name)) ? JSON.parse(readFileSync(join(RESULTS, name), "utf8")) : undefined)
interface Suite { results: { name: string; status: string }[] }
interface Parity { date: string; requests: number; identical: number; accepted: { count: number; reasons: string[] }; operations: Record<string, { requests: number; successes: number; different: number }>; stored: unknown[] }
const suites: Record<"rust" | "development" | "production", Suite | undefined> = { rust: load("suite-rust.json"), development: load("suite-development.json"), production: load("suite-production.json") }
const parity: Parity | undefined = load("parity.json")

const STATUSES = ["Implemented and parity-tested", "Implemented and independently tested", "Implemented but unverified", "Partially implemented", "External integration mocked", "Unsupported", "Not implemented"] as const
type Status = (typeof STATUSES)[number]

const shape = (path: string) => path.replace(/\?.*$/, "").replace(/\{[^}]*\}|\*\w+/g, "{}").replace(/\/$/, "")
const suiteDir = join(REPO, "crates/solace-api-tests/tests/api")
const suiteSources = filesIn(suiteDir, (p) => p.endsWith(".rs")).map((p) => ({ module: p.slice(suiteDir.length + 1).replace(/\.rs$/, "").replaceAll("/", "::"), text: readFileSync(p, "utf8") }))
/** The suite modules that name a route, with the method when the call shows one. */
const mentions = suiteSources.flatMap(({ module, text }) =>
  [...text.matchAll(/"((?:\/api|\/\.well-known)[^"]*)"/g)].map((m) => {
    const call = text.slice(Math.max(0, m.index - 60), m.index).match(/(?:\.|::)(get|post|put|patch|delete)\w*\W*(?:&?format!\(\s*)?$/i)
    return { module, path: shape(m[1] ?? ""), method: call?.[1]?.toUpperCase() }
  }),
)
const modulesFor = (method: string, path: string) => [...new Set(mentions.filter((m) => m.path === shape(path) && (m.method === undefined || m.method === method)).map((m) => m.module))].sort()
const tally = (suite: Suite | undefined, module: string) => {
  const own = (suite?.results ?? []).filter((r) => r.name.startsWith(`${module}::`))
  return { passed: own.filter((r) => r.status === "ok").length, total: own.length }
}

/** The relay's routes answer every method and any path below them, so their parity requests are summed. */
function relayed({ method, path }: { method: string; path: string }) {
  if (method !== "ANY") return undefined
  const pattern = new RegExp(`^\\w+ ${path.replaceAll(".", "\\.").replace("/{*rest}", "/.*")}$`)
  const own = Object.entries(parity?.operations ?? {}).filter(([route]) => pattern.test(route)).map(([, counted]) => counted)
  const sum = (name: "requests" | "successes" | "different") => own.reduce((total, counted) => total + counted[name], 0)
  return own.length > 0 ? { requests: sum("requests"), successes: sum("successes"), different: sum("different") } : undefined
}

const found = inventory()
const served = new Set(bloodRoutes().map((r) => `${r.method} ${shape(r.path)}`))
const contract = compareContracts()

const rows = [...found.documented.map((o) => ({ ...o, hidden: false })), ...found.rust.hiddenRoutes.map((r) => ({ ...r, id: "", tag: "Outside the OpenAPI document", hidden: true }))].map((route) => {
  const modules = modulesFor(route.method, route.path)
  const key = route.id || `${route.method} ${route.path}`
  const compared = parity?.operations[key] ?? relayed(route)
  const serves = (route.method === "ANY" ? ["GET", "POST", "PUT", "PATCH", "DELETE"] : [route.method]).every((method) => served.has(`${method} ${shape(route.path)}`))
  const suitePasses = modules.some((m) => tally(suites.development, m).passed > 0)
  const status: Status = !serves
    ? "Not implemented"
    : PARTIAL[key] || (compared?.different ?? 0) > 0
      ? "Partially implemented"
      : MOCKED[key]
        ? "External integration mocked"
        : (compared?.successes ?? 0) > 0
          ? "Implemented and parity-tested"
          : suitePasses
            ? "Implemented and independently tested"
            : "Implemented but unverified"
  const document = contract.operations.find((o) => o.name === `${route.method} ${route.path}`)
  const contractState = route.hidden ? "not documented" : !document?.implemented ? "missing" : document.differences.length === 0 ? "identical" : `${document.differences.length} differences`
  return { ...route, key, modules, compared, status, contractState, note: PARTIAL[key] ?? MOCKED[key] ?? "" }
})

const percent = (part: number, whole: number) => `${((100 * part) / whole).toFixed(1)}%`
const documented = rows.filter((r) => !r.hidden)
const counts = (list: typeof rows) => STATUSES.map((status) => ({ status, count: list.filter((r) => r.status === status).length })).filter((c) => c.count > 0)
const table = (head: string[], body: (string | number)[][]) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...body.map((cells) => `| ${cells.join(" | ")} |`)].join("\n")
const identical = <T extends { implemented: boolean; differences: string[] }>(items: T[]) => items.filter((i) => i.implemented && i.differences.length === 0).length
const names = (suite: Suite | undefined) => new Set((suite?.results ?? []).filter((r) => r.status === "ok").map((r) => r.name))
/** What the reference passes from outside its own process, which is what the suite can say about any external backend. */
const applicable = names(suites.rust)
const passed = (suite: Suite | undefined) => (suite ? `${[...names(suite)].filter((name) => applicable.has(name)).length} of ${applicable.size}` : "not run")
const missed = [...applicable].filter((name) => [suites.development, suites.production].some((suite) => suite && !names(suite).has(name))).sort()
const modules = Object.keys(found.rust.suiteModules).map((m) => m.replaceAll("/", "::")).filter((m) => tally(suites.rust, m).total + tally(suites.development, m).total > 0).sort()

const text = `# Compatibility with the Rust reference

Generated by \`just compatibility\` from the repository, the Blood binary and the result files in \`generated/results/\`. Do not edit by hand: change \`tests/capabilities.ts\` or rerun the checks.

## Totals

${table(
  ["Status", "Documented operations", "Share", "Undocumented routes"],
  STATUSES.map((status) => [status, documented.filter((r) => r.status === status).length, percent(documented.filter((r) => r.status === status).length, documented.length), rows.filter((r) => r.hidden && r.status === status).length]),
)}

${table(
  ["Check", "Result"],
  [
    ["Documented operations served", `${documented.filter((r) => r.status !== "Not implemented").length} of ${documented.length}`],
    ["Undocumented routes served", `${rows.filter((r) => r.hidden && r.status !== "Not implemented").length} of ${rows.filter((r) => r.hidden).length}`],
    ["OpenAPI operations identical", `${identical(contract.operations)} of ${contract.operations.length}`],
    ["OpenAPI component schemas identical", `${identical(contract.components)} of ${contract.components.length}`],
    ["Parity answers identical", parity ? `${parity.identical} of ${parity.requests}, ${parity.stored.length} tables differ` : "not run"],
    ["Black-box suite tests that can judge an external backend (the Rust reference passes them on this setup)", `${applicable.size} of ${suites.rust?.results.length ?? 0}`],
    ["Black-box suite, Blood in development mode", passed(suites.development)],
    ["Black-box suite, Blood in production mode", passed(suites.production)],
  ],
)}

How a route gets its status:

- **Implemented and parity-tested**: both backends answered the same requests identically, at least one of them successful, on databases with equal content.
- **Implemented and independently tested**: no successful parity request, but a module of the black-box API suite that uses the route passes against Blood.
- **Implemented but unverified**: served, without either of those.
- **Partially implemented**: a parity difference is left or a known part is missing; the note says which.
- **External integration mocked**: the success path needs a third party that this experiment never contacts.

## Capabilities

${table(["Capability", "Built with", "Status", "How"], CAPABILITIES.map((c) => [c.name, c.built, c.status, c.how]))}

## Suite modules

Tests that start their own server (\`spawn_with_config\`, \`spawn_with_feed\`, \`another_process\`) always run Rust in-process, so they say nothing about an external backend and fail on this setup for both: ${(suites.rust?.results ?? []).filter((r) => r.status !== "ok").map((r) => `\`${r.name}\``).join(", ")}.

${missed.length ? `Passed by the reference but not by Blood in every run: ${missed.map((name) => `\`${name}\``).join(", ")}.` : "Blood passes every test the reference passes, in both modes."}

${table(
  ["Module", "Rust", "Blood development", "Blood production"],
  modules.map((m) => [m, ...[suites.rust, suites.development, suites.production].map((s) => { const t = tally(s, m); return t.total ? `${t.passed}/${t.total}` : "–" })]),
)}

## Routes

${[...new Set(rows.map((r) => r.tag))]
  .map((tag) => {
    const own = rows.filter((r) => r.tag === tag)
    return `### ${tag}\n\n${counts(own).map((c) => `${c.status}: ${c.count}`).join(", ")}\n\n${table(
      ["Route", "Status", "Contract", "Parity requests (successful)", "Suite modules", "Note"],
      own.map((r) => [`\`${r.method} ${r.path}\``, r.status, r.contractState, r.compared ? `${r.compared.requests} (${r.compared.successes})` : "–", r.modules.join(", ") || "–", r.note]),
    )}`
  })
  .join("\n\n")}
`
writeFileSync(join(ROOT, "docs/compatibility.md"), text)
for (const { status, count } of counts(documented)) console.log(`${status}: ${count} of ${documented.length}`)
