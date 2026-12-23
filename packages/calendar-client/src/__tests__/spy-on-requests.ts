import { jest } from "@jest/globals";

import { apiPath, type Method } from "../api-paths";
import type { HttpClient } from "../http-client";

type WireCall = (
  path: string,
  body?: unknown,
  options?: object,
) => Promise<never>;

type TypedCall = {
  path?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
};

/** Spies on one method, with every call seen as the URL and body it sends. */
export function spyOnRequests(client: HttpClient, method: Method) {
  const send = client[method].bind(client) as (
    path: string,
    request: object,
  ) => Promise<never>;
  const wire = jest.fn<WireCall>((url, body, options) =>
    send(url, { body, ...options }),
  );
  const stub = async (template: string, request: TypedCall = {}) => {
    const { path, query, body, ...options } = request;
    const url = apiPath(template, path, query);
    if (Object.keys(options).length > 0) return wire(url, body, options);
    return body === undefined ? wire(url) : wire(url, body);
  };
  jest.spyOn(client, method).mockImplementation(stub as never);
  return wire;
}
