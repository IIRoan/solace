import type { paths } from "@workspace/api-contracts";
import type { JsonRevived } from "./http-client";

export type Method = "get" | "put" | "post" | "delete";

/** The paths of the API's OpenAPI document that answer this method. */
export type PathFor<M extends Method> = {
  [P in keyof paths]: [NonNullable<paths[P][M]>] extends [never] ? never : P;
}[keyof paths];

type Operation<P extends keyof paths, M extends Method> = NonNullable<
  paths[P][M]
>;

type JsonContent<T> = T extends { content: { "application/json": infer Body } }
  ? Body
  : undefined;

type Success<Op> = Op extends { responses: { 200: infer Response } }
  ? JsonContent<Response>
  : undefined;

/** What the client resolves to for one operation, its instants revived. */
export type ApiResult<P extends keyof paths, M extends Method> = JsonRevived<
  Success<Operation<P, M>>
>;

type RequestBody<Op> = Op extends { requestBody: infer Body }
  ? { body: JsonContent<Body> }
  : Op extends { requestBody?: infer Body }
    ? [Exclude<Body, undefined>] extends [never]
      ? { body?: never }
      : { body?: JsonContent<Exclude<Body, undefined>> }
    : { body?: never };

type Parameters<Op, In extends "path" | "query"> = Op extends {
  parameters: { [K in In]: infer Values };
}
  ? { [K in In]: Values }
  : Op extends { parameters: { [K in In]?: infer Values } }
    ? [Exclude<Values, undefined>] extends [never]
      ? { [K in In]?: never }
      : { [K in In]?: Exclude<Values, undefined> }
    : { [K in In]?: never };

type OperationInput<Op> = RequestBody<Op> &
  Parameters<Op, "path"> &
  Parameters<Op, "query">;

/** The path parameters, query and body one operation takes; a union of paths is resolved one by one, never multiplied out. */
export type ApiInput<
  P extends keyof paths,
  M extends Method,
> = P extends unknown ? OperationInput<Operation<P, M>> : never;

type KnownKeys<T> = T extends unknown ? keyof T : never;

/** Refuses fields the API does not take, which TypeScript itself checks only on fresh object literals. */
type NoExtraFields<Given, Expected> = {
  [Key in Exclude<keyof Given, KnownKeys<Expected>>]: never;
};

type Exact<Input, Expected> = Input extends { body: infer Given }
  ? Expected extends { body?: infer Body }
    ? { body: NoExtraFields<Given, NonNullable<Body>> }
    : unknown
  : unknown;

/** The request argument: optional when the operation needs no parameter, query or body. */
export type RequestArgs<Input, Expected, Options> = {} extends Expected
  ? [request?: Input & Exact<Input, Expected> & Options]
  : [request: Input & Exact<Input, Expected> & Options];

/** Fills `{name}` segments, each encoded so an id can never change the route. */
export function apiPath(
  template: string,
  parameters: Record<string, unknown> = {},
  query: Record<string, unknown> = {},
): string {
  const path = template.replace(/\{(\w+)\}/g, (_segment, name: string) =>
    encodeURIComponent(String(parameters[name])),
  );
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) search.set(name, String(value));
  }
  const text = search.toString();
  return text ? `${path}?${text}` : path;
}
