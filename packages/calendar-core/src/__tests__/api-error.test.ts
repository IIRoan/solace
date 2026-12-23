import { describe, expect, it } from "@jest/globals";
import {
  CLIENT_ERROR,
  isEventNotFoundError,
  isForeignAnswer,
  isInvalidField,
  isNetworkError,
  isPasskeyStepUpRequiredError,
  parseApiError,
  UNEXPECTED_ANSWER_MESSAGE,
} from "../api-error";

const answer = (statusCode: number, body: unknown) =>
  parseApiError(statusCode, "Status text", JSON.stringify(body));

describe("parseApiError", () => {
  it("keeps the code and details the API documents", () => {
    expect(
      answer(400, {
        error: "Validation Error",
        code: "VALIDATION",
        message: "Required",
        statusCode: 400,
        details: { issues: [{ path: "start", message: "Required" }] },
        requestId: "request-1",
        timestamp: "2026-12-22T00:00:00.000Z",
      }),
    ).toEqual({
      error: "Validation Error",
      code: "VALIDATION",
      message: "Required",
      statusCode: 400,
      details: { issues: [{ path: "start", message: "Required" }] },
    });
  });

  it.each([
    ["an unknown code", { code: "TEAPOT", message: "Short and stout" }],
    [
      "malformed details",
      { details: [{ message: "x" }], message: "Short and stout" },
    ],
  ])("drops %s and keeps the rest", (_label, body) => {
    expect(answer(418, body)).toEqual({
      error: "HTTP Error",
      message: "Short and stout",
      statusCode: 418,
    });
  });

  it("never takes a gateway's answer for an error of this client's own", () => {
    const refused = answer(502, { error: CLIENT_ERROR, message: "upstream connection reset by peer" });
    expect(isForeignAnswer(refused)).toBe(true);
  });

  it.each([
    ["a proxy's text", "upstream connect error", UNEXPECTED_ANSWER_MESSAGE],
    ["an empty body", "", UNEXPECTED_ANSWER_MESSAGE],
    ["a JSON body without a message", "[]", "Bad Gateway"],
  ])("describes %s", (_label, body, message) => {
    expect(parseApiError(502, "Bad Gateway", body)).toEqual({
      error: "HTTP Error",
      message,
      statusCode: 502,
    });
  });
});

describe("error checks", () => {
  it("read the code, never the message", () => {
    const missing = answer(404, {
      code: "EVENT_NOT_FOUND",
      message: "Reworded",
    });
    expect(isEventNotFoundError(missing)).toBe(true);
    expect(isPasskeyStepUpRequiredError(missing)).toBe(false);
    expect(
      isEventNotFoundError(
        answer(404, {
          code: "NOT_FOUND",
          message: "Event not found or access denied",
        }),
      ),
    ).toBe(false);
    expect(
      isPasskeyStepUpRequiredError(
        answer(403, { code: "PASSKEY_STEP_UP_REQUIRED", message: "Reworded" }),
      ),
    ).toBe(true);
    expect(
      isPasskeyStepUpRequiredError(
        answer(403, { code: "FORBIDDEN", message: "Not an attendee" }),
      ),
    ).toBe(false);
  });

  it("find a refused field in a rule's answer and in a schema's", () => {
    const rule = answer(400, {
      code: "VALIDATION",
      message: "x",
      details: { field: "color" },
    });
    const schema = answer(400, {
      code: "VALIDATION",
      message: "x",
      details: { issues: [{ path: "color", message: "x" }] },
    });
    expect(
      [rule, schema].map((error) => isInvalidField(error, "color")),
    ).toEqual([true, true]);
    expect(
      [rule, schema].map((error) => isInvalidField(error, "name")),
    ).toEqual([false, false]);
  });

  it("tells a request nothing answered from one the API refused", () => {
    expect(
      isNetworkError({ error: "Network Error", message: "x", statusCode: 0 }),
    ).toBe(true);
    expect(isNetworkError(answer(503, {}))).toBe(false);
  });
});
