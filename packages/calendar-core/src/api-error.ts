import type { Schema } from "@workspace/api-contracts";
import * as z from "./zod";

export type ApiErrorCode = Schema<"ErrorCode">;

/** An error answer of the API, or a failed request the client describes itself (`statusCode` 0 when nothing answered). */
export interface ApiError {
  error: string;
  message: string;
  statusCode: number;
  code?: ApiErrorCode;
  details?: Schema<"ErrorDetails">;
}

/** What a person reads when an answer did not come from the API, or not in a form it sends. */
export const UNEXPECTED_ANSWER_MESSAGE =
  "Solace did not answer as expected. Try again in a moment.";

const text = z.string().min(1).optional().catch(undefined);

const errorBodySchema = z.object({
  error: text,
  message: text,
  code: z
    .enum({
      VALIDATION: "VALIDATION",
      PARSE: "PARSE",
      UNAUTHORIZED: "UNAUTHORIZED",
      PASSKEY_STEP_UP_REQUIRED: "PASSKEY_STEP_UP_REQUIRED",
      FORBIDDEN: "FORBIDDEN",
      NOT_FOUND: "NOT_FOUND",
      EVENT_NOT_FOUND: "EVENT_NOT_FOUND",
      ACCOUNT_NOT_FOUND: "ACCOUNT_NOT_FOUND",
      DUPLICATE_REMINDERS: "DUPLICATE_REMINDERS",
      CONFLICT: "CONFLICT",
      MASKED_ADDRESS_LIMIT: "MASKED_ADDRESS_LIMIT",
      RATE_LIMITED: "RATE_LIMITED",
      UPSTREAM_SERVICE: "UPSTREAM_SERVICE",
      SERVICE_UNAVAILABLE: "SERVICE_UNAVAILABLE",
      INTERNAL: "INTERNAL",
    } satisfies { [Code in ApiErrorCode]: Code })
    .optional()
    .catch(undefined),
  details: z
    .object({
      field: z.string().optional(),
      issues: z
        .array(z.object({ path: z.string(), message: z.string() }))
        .optional(),
    })
    .optional()
    .catch(undefined),
});

function readJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** What the client calls an error of its own that it passes on in this form. */
export const CLIENT_ERROR = "Unknown Error";

/** Reads an error answer; a proxy's HTML or an unknown shape keeps only what is certain, its status. */
export function parseApiError(
  statusCode: number,
  statusText: string,
  body: string,
): ApiError {
  const json = readJson(body);
  const { error, message, code, details } =
    errorBodySchema.safeParse(json).data ?? {};
  const fallback =
    json === undefined ? UNEXPECTED_ANSWER_MESSAGE : statusText;
  return {
    error: !error || error === CLIENT_ERROR ? "HTTP Error" : error,
    message: message ?? (fallback || `HTTP ${statusCode}`),
    statusCode,
    ...(code ? { code } : {}),
    ...(details ? { details } : {}),
  };
}

/** Type guard for API errors thrown by the calendar HTTP client. */
export function isApiError(value: unknown): value is ApiError {
  return (
    typeof value === "object" &&
    value !== null &&
    "statusCode" in value &&
    typeof value.statusCode === "number" &&
    "message" in value &&
    typeof value.message === "string"
  );
}

/** An answer the API did not write, as a gateway's; its text is not for people. */
export function isForeignAnswer(value: unknown): value is ApiError {
  return isApiError(value) && value.statusCode >= 400 && !value.code && value.error !== CLIENT_ERROR;
}

function hasCode(value: unknown, code: ApiErrorCode): value is ApiError {
  return isApiError(value) && value.code === code;
}

/** The event is gone or was never this account's. */
export function isEventNotFoundError(value: unknown): value is ApiError {
  return hasCode(value, "EVENT_NOT_FOUND");
}

/** The signed-in account no longer exists; a gateway's own 404 never carries this code. */
export function isAccountNotFoundError(value: unknown): value is ApiError {
  return hasCode(value, "ACCOUNT_NOT_FOUND");
}

/** The session still owes a passkey check. */
export function isPasskeyStepUpRequiredError(
  value: unknown,
): value is ApiError {
  return hasCode(value, "PASSKEY_STEP_UP_REQUIRED");
}

/** The API answered, but a service it asked did not. */
export function isUpstreamError(value: unknown): value is ApiError {
  return hasCode(value, "UPSTREAM_SERVICE");
}

/** The request reached no server. */
export function isNetworkError(value: unknown): value is ApiError {
  return isApiError(value) && value.statusCode === 0;
}

/** Whether the API refused this field of the request. */
export function isInvalidField(value: unknown, field: string): boolean {
  if (!hasCode(value, "VALIDATION")) return false;
  const { details } = value;
  return (
    details?.field === field ||
    (details?.issues?.some((issue) => issue.path === field) ?? false)
  );
}
