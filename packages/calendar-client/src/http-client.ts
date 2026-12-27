import type { components, Schema } from "@workspace/api-contracts";
import {
  isPasskeyStepUpRequiredError,
  encryptionProtocolHeaders,
  isUnreachableError,
  isUnreachableStatus,
  isUpstreamError,
  parseApiError,
  reportReachability,
  type ApiError,
} from "@workspace/calendar-core";
import { sanitizeContext } from "@workspace/calendar-core/report-redaction";
import { createLogger } from "@workspace/logger";
import {
  apiPath,
  type ApiInput,
  type ApiResult,
  type Method,
  type PathFor,
  type RequestArgs,
} from "./api-paths";

const log = createLogger("http-client");

export interface HttpClientConfig {
  /** Base URL for all API requests (e.g. "http://localhost:4001"). */
  baseURL: string;
  /** Request timeout in milliseconds. Defaults to 10 000. */
  timeout?: number;
  /** Lets the timeout cover reading the answer too; leave it off where a large answer may take longer. */
  timeoutCoversBody?: boolean;
  /** Maximum number of retries on retryable errors. Defaults to 3. */
  retries?: number;
  /** Base delay between retries in milliseconds. Defaults to 1 000. */
  retryDelay?: number;
  /** Fetch credentials mode. Defaults to "include". */
  credentials?: RequestCredentials;
  /** Extra headers merged into every request, for platform-specific auth (e.g. Bearer tokens on native). */
  getHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
  /** Optional callback invoked when the API returns 401. */
  onAuthError?: (statusCode: 401) => void;
  /** Optional callback invoked when passkey step-up is required. */
  onPasskeyStepUpRequired?: () => void;
  onResponseHeaders?: (
    headers: Headers,
    requestHeaders: Headers,
  ) => void | Promise<void>;
}

export interface RequestOptions extends Omit<RequestInit, "body" | "method"> {
  isCurrent?: () => boolean;
  /** Opt in for side-effect-free POST endpoints (e.g. validation/preview) that are safe to retry on transient network/5xx errors. */
  idempotent?: boolean;
  timeout?: number;
  retries?: number;
}

/** A request before its path and body are written out; the public methods type each part per route. */
interface RouteRequest extends RequestOptions {
  path?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
}

/** A refusal that asks for a longer wait than this is reported, so nothing seems to hang. */
const MAX_RETRY_AFTER_MS = 5_000;

/** The wait a `Retry-After` header asks for, in seconds or until a date; 0 without one. */
function retryAfterMs(header: string | null): number {
  if (!header) return 0;
  const seconds = parseInt(header, 10);
  return (isNaN(seconds) ? Date.parse(header) - Date.now() : seconds * 1000) || 0;
}

const REVIVED_DATE_KEYS = [
  "start",
  "end",
  "createdAt",
  "updatedAt",
  "syncedAt",
  "lastSeenAt",
] as const;

const revivedDateKeys = new Set<string>(REVIVED_DATE_KEYS);

type RevivedDateKey = (typeof REVIVED_DATE_KEYS)[number];

const IDEMPOTENT_METHODS: ReadonlySet<Method> = new Set([
  "get",
  "put",
  "delete",
]);

type RevivedField<Value, Revived> = Value extends string
  ? Revived
  : JsonRevived<Value>;

/** A JSON body as `HttpClient` returns it: `transformDates` turns these instants into `Date`s and token text into arrays. */
export type JsonRevived<T> = T extends Date
  ? T
  : T extends readonly (infer Item)[]
    ? JsonRevived<Item>[]
    : T extends object
      ? {
          [Key in keyof T]: Key extends RevivedDateKey
            ? RevivedField<T[Key], Date>
            : Key extends "blindIndexTokens"
              ? RevivedField<T[Key], string[]>
              : JsonRevived<T[Key]>;
        }
      : T;

/** An API response component as `HttpClient` returns it. */
export type ApiResponse<Name extends keyof components["schemas"]> = JsonRevived<
  Schema<Name>
>;

export class HttpClient {
  readonly baseURL: string;
  private timeout: number;
  private timeoutCoversBody: boolean;
  private retries: number;
  private retryDelay: number;
  private credentials: RequestCredentials;
  private getHeaders?: () =>
    Record<string, string> | Promise<Record<string, string>>;
  private onAuthError?: (statusCode: 401) => void;
  private onPasskeyStepUpRequired?: () => void;
  private onResponseHeaders?: HttpClientConfig["onResponseHeaders"];

  constructor(config: HttpClientConfig) {
    this.baseURL = config.baseURL;
    this.timeout = config.timeout ?? 10_000;
    this.timeoutCoversBody = config.timeoutCoversBody ?? false;
    this.retries = config.retries ?? 3;
    this.retryDelay = config.retryDelay ?? 1_000;
    this.credentials = config.credentials ?? "include";
    this.getHeaders = config.getHeaders;
    this.onAuthError = config.onAuthError;
    this.onPasskeyStepUpRequired = config.onPasskeyStepUpRequired;
    this.onResponseHeaders = config.onResponseHeaders;
  }

  /** Ends early once the caller gives up. */
  private delay(ms: number, signal?: AbortSignal | null): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal?.addEventListener("abort", done, { once: true });
    });
  }

  private errorName(error: unknown): string {
    return error instanceof Error ? error.name : "";
  }

  /** Status from either `status` (Response-like) or `statusCode` (ApiError). */
  private errorStatus(error: unknown): number | undefined {
    if (typeof error !== "object" || error === null) {
      return undefined;
    }
    const record = error as { status?: unknown; statusCode?: unknown };
    if (typeof record.status === "number") {
      return record.status;
    }
    return typeof record.statusCode === "number"
      ? record.statusCode
      : undefined;
  }

  /** A POST may already be applied when it fails or times out, so it repeats only on answers that mean "not processed". */
  private isRetryableError(error: unknown, idempotent: boolean): boolean {
    const status = this.errorStatus(error);
    if (status === 408 || status === 429) {
      return true;
    }
    if (!idempotent) {
      return false;
    }

    const name = this.errorName(error);
    if (name === "TypeError" || name === "AbortError") {
      return true;
    }

    return status !== undefined && status >= 500 && status < 600;
  }

  private logHttpError(response: Response, details: unknown): void {
    const message = `HTTP ${response.status} Error Response:`;

    if (response.status >= 500) {
      log.error(message, details);
      return;
    }

    log.warn(message, details);
  }

  private async parseErrorResponse(response: Response): Promise<ApiError> {
    try {
      const apiError = parseApiError(
        response.status,
        response.statusText,
        await response.text(),
      );

      // Paths can carry an email (mail key lookups) and messages user input, so the shared policy drops both.
      this.logHttpError(
        response,
        sanitizeContext({ url: response.url, ...apiError }),
      );
      return apiError;
    } catch (parseError) {
      log.error("Failed to parse error response:", parseError);
      return {
        error: "HTTP Error",
        message: response.statusText || `HTTP ${response.status}`,
        statusCode: response.status,
      };
    }
  }

  private async send<Result>(
    method: Method,
    template: string,
    request: RouteRequest = {},
  ): Promise<Result> {
    const {
      path,
      query,
      body,
      timeout = this.timeout,
      retries = this.retries,
      isCurrent,
      idempotent = IDEMPOTENT_METHODS.has(method),
      signal: externalSignal,
      headers,
      ...fetchOptions
    } = request;

    const fullUrl = `${this.baseURL}${apiPath(template, path, query)}`;

    // Resolve platform-specific headers once per request
    const extraHeaders = this.getHeaders ? await this.getHeaders() : {};
    if (isCurrent && !isCurrent()) throw new Error("Account session changed.");

    let lastError: unknown;

    for (let attempt = 0; attempt <= retries; attempt++) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeout);
      let askedWait = 0;

      // Wire external AbortSignal (if provided) to our internal controller
      let abortListener: (() => void) | null = null;
      if (externalSignal) {
        if (externalSignal.aborted) {
          controller.abort();
        } else {
          abortListener = () => controller.abort();
          externalSignal.addEventListener("abort", abortListener, {
            once: true,
          });
        }
      }

      const requestOptions: RequestInit = {
        ...fetchOptions,
        method: method.toUpperCase(),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        credentials: this.credentials,
        headers: {
          ...encryptionProtocolHeaders(),
          // Only set JSON Content-Type when a body is present. Empty DELETE/GET with application/json makes the API try to parse and return 400 PARSE.
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...extraHeaders,
          ...headers,
        },
      };

      try {
        if (isCurrent && !isCurrent())
          throw new Error("Account session changed.");
        const response = await fetch(fullUrl, requestOptions);
        if (!this.timeoutCoversBody) clearTimeout(timeoutId);
        if (abortListener && externalSignal) {
          externalSignal.removeEventListener("abort", abortListener);
          abortListener = null;
        }

        if (!isUnreachableStatus(response.status))
          reportReachability("api", true);
        await this.onResponseHeaders?.(
          response.headers,
          new Headers(requestOptions.headers),
        );

        if (!response.ok) {
          askedWait = retryAfterMs(response.headers.get("retry-after"));
          throw await this.parseErrorResponse(response);
        }

        // Handle empty responses (like DELETE operations)
        const contentType = response.headers.get("content-type");
        if (!contentType || !contentType.includes("application/json")) {
          return {} as Result;
        }

        const data: unknown = await response.json();
        // The API's own suite pins every answer to the contract `Result` comes from.
        return this.transformDates(data) as Result;
      } catch (error) {
        if (abortListener && externalSignal) {
          externalSignal.removeEventListener("abort", abortListener);
          abortListener = null;
        }
        lastError = error;

        // Don't retry authentication errors
        const statusCode = this.errorStatus(error);
        if (statusCode === 401 || statusCode === 403) {
          if (statusCode === 401) {
            this.onAuthError?.(401);
          }
          if (isPasskeyStepUpRequiredError(error)) {
            this.onPasskeyStepUpRequired?.();
          }
          throw error;
        }

        if (
          attempt < retries &&
          !externalSignal?.aborted &&
          askedWait <= MAX_RETRY_AFTER_MS &&
          this.isRetryableError(error, idempotent)
        ) {
          const delayMs = Math.max(this.retryDelay * Math.pow(2, attempt), askedWait);
          const jitter = Math.floor(Math.random() * 250);
          await this.delay(delayMs + jitter, externalSignal);
          continue;
        }

        // Only a site behind the API failed; Mail cannot open without its server, so there it counts as an outage.
        if (isUpstreamError(error) && !template.startsWith("/api/mail/"))
          reportReachability("api", true);
        else if (isUnreachableError(error, externalSignal?.aborted ?? false))
          reportReachability("api", false);
        throw error;
      } finally {
        clearTimeout(timeoutId);
      }
    }

    throw lastError;
  }

  private transformDates(value: unknown): unknown {
    if (value === null || value === undefined) {
      return value;
    }

    if (typeof value === "object") {
      const transformed = value as Record<string, unknown>;
      for (const key of Object.keys(transformed)) {
        const item = transformed[key];
        if (key === "blindIndexTokens" && typeof item === "string") {
          try {
            const parsed = JSON.parse(item);
            transformed[key] = Array.isArray(parsed) ? parsed : [];
          } catch {
            transformed[key] = [];
          }
          continue;
        }

        if (revivedDateKeys.has(key) && typeof item === "string") {
          const dateValue = new Date(item);
          transformed[key] = dateValue;
        } else {
          transformed[key] = this.transformDates(item);
        }
      }
      return transformed;
    }

    return value;
  }

  get<P extends PathFor<"get">, const I extends ApiInput<P, "get">>(
    path: P,
    ...request: RequestArgs<I, ApiInput<P, "get">, RequestOptions>
  ): Promise<ApiResult<P, "get">>;
  get(path: string, request?: RouteRequest): Promise<unknown> {
    return this.send("get", path, request);
  }

  post<P extends PathFor<"post">, const I extends ApiInput<P, "post">>(
    path: P,
    ...request: RequestArgs<I, ApiInput<P, "post">, RequestOptions>
  ): Promise<ApiResult<P, "post">>;
  post(path: string, request?: RouteRequest): Promise<unknown> {
    return this.send("post", path, request);
  }

  put<P extends PathFor<"put">, const I extends ApiInput<P, "put">>(
    path: P,
    ...request: RequestArgs<I, ApiInput<P, "put">, RequestOptions>
  ): Promise<ApiResult<P, "put">>;
  put(path: string, request?: RouteRequest): Promise<unknown> {
    return this.send("put", path, request);
  }

  delete<P extends PathFor<"delete">, const I extends ApiInput<P, "delete">>(
    path: P,
    ...request: RequestArgs<I, ApiInput<P, "delete">, RequestOptions>
  ): Promise<ApiResult<P, "delete">>;
  delete(path: string, request?: RouteRequest): Promise<unknown> {
    return this.send("delete", path, request);
  }
}
