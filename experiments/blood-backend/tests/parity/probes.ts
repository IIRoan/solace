// Derives hostile and incomplete requests from the reference OpenAPI document, so every validator answers the same questions.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { REPO } from "../../scripts/lib"
import type { Client, Json } from "./harness"

export type Schema = { [key: string]: any }
export interface Operation {
  readonly id: string
  readonly method: string
  readonly path: string
  readonly definition: Schema
}
const document = JSON.parse(readFileSync(join(REPO, "packages/api-contracts/openapi.json"), "utf8")) as Schema

export const operations: Operation[] = Object.entries(document.paths as Record<string, Record<string, Schema>>).flatMap(([path, item]) =>
  Object.entries(item).map(([method, definition]) => ({ id: String(definition.operationId), method: method.toUpperCase(), path, definition })),
)

export const resolved = (schema: Schema): Schema => (schema.$ref ? resolved(document.components.schemas[String(schema.$ref).split("/").pop() ?? ""]) : schema)

/** A plausible value of a schema; validators decide whether it is also a legal one. */
export function sample(schema: Schema, depth = 0, optional = false): Json {
  const s = resolved(schema)
  if (s.enum) return s.enum[0]
  if (s.oneOf || s.anyOf) return sample((s.oneOf ?? s.anyOf)[0], depth, optional)
  if (s.allOf) return Object.assign({}, ...s.allOf.map((part: Schema) => sample(part, depth, optional)))
  const type = Array.isArray(s.type) ? s.type[0] : s.type
  if (type === "object" || s.properties) {
    if (depth > 4) return {}
    return Object.fromEntries(Object.entries((s.properties ?? {}) as Record<string, Schema>).filter(([name]) => optional || (s.required ?? []).includes(name)).map(([name, value]) => [name, sample(value, depth + 1, optional)]))
  }
  if (type === "array") return s.items && depth < 4 ? [sample(s.items, depth + 1, optional)] : []
  if (type === "integer" || type === "number") return s.minimum ?? 1
  if (type === "boolean") return true
  return s.format === "date-time" ? "2026-01-05T09:00:00.000Z" : "sample"
}

const HOSTILE: [string, Json][] = [
  ["null", null],
  ["empty text", ""],
  ["text", "x"],
  ["number", 3],
  ["fraction", 1.5],
  ["negative", -1],
  ["large", 3_000_000_000],
  ["boolean", true],
  ["list", []],
  ["object", {}],
  ["long text", "y".repeat(70_000)],
]

export const bodyOf = (operation: Operation): Schema | undefined => operation.definition.requestBody?.content?.["application/json"]?.schema

/** Every way a body can be wrong in one place, and the body as a whole. */
export async function probeBody(client: Client, operation: Operation, path: string, refusalsOnly = false) {
  const schema = bodyOf(operation)
  if (!schema) return
  const send = (label: string, options: { body?: unknown; raw?: string; headers?: Record<string, string> }) =>
    client.call(operation.method, path, { ...options, headers: { "content-type": "application/json", ...options.headers }, label: `${operation.id}: ${label}` })
  await send("no body", { raw: "" })
  await send("broken JSON", { raw: "{" })
  await send("a list", { body: [] })
  await send("null", { body: null })
  await send("an empty object", { body: {} })
  await send("another content type", { raw: "a=b", headers: { "content-type": "text/plain" } })
  const base = sample(schema) as Record<string, Json>
  if (typeof base !== "object" || base === null || Array.isArray(base)) return
  await send("an unknown member", { body: { ...base, unexpected: 1 } })
  if (refusalsOnly) return
  for (const name of Object.keys((resolved(schema).properties ?? {}) as object)) {
    const { [name]: _, ...without } = base
    await send(`without ${name}`, { body: without })
    for (const [kind, value] of HOSTILE) await send(`${name} as ${kind}`, { body: { ...base, [name]: value } })
  }
}

/** Every query parameter with values of the wrong kind. */
export async function probeQuery(client: Client, operation: Operation, path: string) {
  const parameters = ((operation.definition.parameters ?? []) as Schema[]).filter((p) => p.in === "query")
  for (const parameter of parameters) {
    for (const value of ["", "x", "-1", "0", "1.5", "true", "99999999999", "2026-01-05T09:00:00.000Z"]) {
      await client.call(operation.method, `${path}?${String(parameter.name)}=${encodeURIComponent(value)}`, { label: `${operation.id}: ${String(parameter.name)}=${value}` })
    }
  }
}

/** `/api/calendars/abc` as the documented operation it reached. */
const patterns = operations.map((o) => ({ id: o.id, method: o.method, plain: !o.path.includes("{"), pattern: new RegExp(`^${o.path.replace(/\{[^}]+\}/g, "[^/]+")}/?$`) }))
export function operationOf(route: string) {
  const [method = "", path = ""] = route.split(" ")
  const found = patterns.filter((p) => p.method === method && p.pattern.test(path))
  return (found.find((p) => p.plain) ?? found[0])?.id ?? route
}
