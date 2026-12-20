import assert from "node:assert/strict";
import { test } from "node:test";
import { publish, samplesOf, summary, type Sample } from "./results.ts";

const blocked: Sample[] = [
  { check: "sign-in", status: "failed", ms: 175 },
  { check: "calendar", status: "skipped", ms: 0 },
  { check: "search", status: "skipped", ms: 0 },
  { check: "inbox", status: "skipped", ms: 0 },
  { check: "reader", status: "skipped", ms: 0 },
];

test("a failed sign-in sends one observation and a heartbeat without raw diagnostics", async () => {
  const calls: string[] = [];
  const raw = blocked.map(({ check, status, ms }) => ({
    name: check,
    status,
    duration: ms / 1000,
    error: "private",
  }));
  const samples = samplesOf(raw);
  assert.deepEqual(samples, blocked);
  await publish(samples, "test-only", async (url, init) => {
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "error");
    assert.equal(
      new Headers(init?.headers).get("authorization"),
      "Bearer test-only",
    );
    assert.equal(init?.body, undefined);
    calls.push(String(url));
    return new Response();
  });
  assert.deepEqual(calls, [
    "https://status.solace.onl/api/v1/endpoints/web_sign-in/external?success=false&duration=175ms",
    "https://status.solace.onl/api/v1/endpoints/web_heartbeat/external?success=true&duration=0ms",
  ]);
  assert.doesNotMatch(summary(samples, false), /private|test-only/);
  assert.match(summary(samples, false), /reader — skipped/);
});

test("incomplete execution or a rejected observation cannot renew the heartbeat", async () => {
  assert.throws(() => samplesOf(undefined));
  const calls: string[] = [];
  await assert.rejects(
    publish(blocked, "unused", async (url) => {
      calls.push(String(url));
      return new Response("private", { status: 401 });
    }),
    /Gatus rejected result/,
  );
  assert.equal(calls.length, 1);
});
