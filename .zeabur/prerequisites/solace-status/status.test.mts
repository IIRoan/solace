import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { checks } from "../../../e2e/monitoring/results";
import { readFileSync } from "node:fs";
import { Database } from "bun:sqlite";
import { test } from "bun:test";
import { runInNewContext } from "node:vm";

test("the second failure confirms the original event, even after raw samples expire", () => {
  const db = new Database(":memory:");
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE endpoint_events (endpoint_event_id INTEGER PRIMARY KEY, endpoint_id, event_type, event_timestamp);
    CREATE TABLE endpoint_results (endpoint_result_id INTEGER PRIMARY KEY, endpoint_id, success, timestamp, suite_result_id);
    ${readFileSync(new URL("./confirmation.sql", import.meta.url), "utf8")}
  `);
  const confirmed = () => db.query<{ event_id: number }, []>("SELECT event_id FROM solace_confirmed_events").all().map(row => row.event_id);
  db.exec(`
    INSERT INTO endpoint_events VALUES (1, 1, 'UNHEALTHY', 0);
    INSERT INTO endpoint_results VALUES (1, 1, 0, 0, NULL);
    INSERT INTO endpoint_events VALUES (2, 1, 'HEALTHY', 300);
    INSERT INTO endpoint_results VALUES (2, 1, 1, 300, NULL);
    INSERT INTO endpoint_events VALUES (3, 1, 'UNHEALTHY', 600);
    INSERT INTO endpoint_results VALUES (3, 1, 0, 600, NULL);
    INSERT INTO endpoint_results VALUES (4, 2, 0, 601, NULL);
  `);
  assert.deepEqual(confirmed(), []);
  db.exec("INSERT INTO endpoint_results VALUES (5, 1, 0, 900, NULL), (6, 1, 0, 1200, NULL)");
  assert.deepEqual(confirmed(), [3]);
  assert.equal(db.query<{ n: number }, []>("SELECT count(*) n FROM endpoint_results WHERE success = 0").get()?.n, 5);
  db.exec("DELETE FROM endpoint_results");
  assert.deepEqual(confirmed(), [3]);
  db.exec("DELETE FROM endpoint_events");
  assert.deepEqual(confirmed(), []);
  db.close();
});

test("show confirmed outages immediately and keep resolved incidents from one minute", () => {
  const html = readFileSync("status.html", "utf8");
  const source = ["const MIN_INCIDENT_MS =", "const stateOf =", "function incidentsOf("].map(start => {
    const from = html.indexOf(start);
    assert.ok(from > 0);
    const end = html.indexOf(start.includes("MIN_") ? "\n" : "\n  }", from);
    return html.slice(from, end + (start.includes("MIN_") ? 0 : 4));
  }).join("\n");
  const page = runInNewContext(source + "\n({ stateOf, incidentsOf })") as {
    stateOf(value: object): string;
    incidentsOf(value: object): { start: number; end: number | null }[];
  };
  const sample = (minutes: number) => ({ results: [{ success: true, timestamp: new Date(Date.now() - minutes * 60_000).toISOString() }] });
  assert.equal(page.stateOf({ key: "web_reader", ...sample(44) }), "up");
  assert.equal(page.stateOf({ key: "web_reader", ...sample(46) }), "unknown");
  assert.equal(page.stateOf({ key: "application_website", ...sample(46) }), "up");
  const failed = { success: false };
  const outage = { results: [failed, failed], events: [{ type: "UNHEALTHY", timestamp: new Date(0).toISOString() }], confirmedStarts: [0] };
  assert.equal(page.stateOf({ results: [{ success: true }, failed] }), "checking");
  assert.equal(page.stateOf(outage), "down");
  assert.equal(page.incidentsOf(outage)[0]?.end, null);
  const recovered = (ms: number) => ({
    ...outage, results: [failed, { success: true }],
    events: [...outage.events, { type: "HEALTHY", timestamp: new Date(ms).toISOString() }],
  });
  assert.equal(page.stateOf(recovered(60000)), "up");
  assert.equal(page.incidentsOf({ ...recovered(300000), confirmedStarts: [] }).length, 0);
  assert.equal(page.incidentsOf(recovered(59999)).length, 0);
  assert.equal(page.incidentsOf(recovered(60000)).length, 1);
});

test("the overlay only registers web checks with a token and watches the runner separately", () => {
  const script = readFileSync("entrypoint.sh", "utf8");
  const fragment = script.slice(script.indexOf("intervals = {"), script.indexOf("path.write_text(yaml.safe_dump"));
  const html = readFileSync("status.html", "utf8");
  const run = (token: string) => {
    const output = execFileSync("python3", ["-c", `
import json, os
config = {"storage": {}, "alerting": {"discord": {"default-alert": {}}}, "endpoints": []}
${fragment}
assert "web_reader" in config["storage"]["preserve-endpoint-keys"]
print(json.dumps(config.get("external-endpoints", [])))
`], { env: { PATH: process.env.PATH, GATUS_TOKEN: token }, encoding: "utf8" });
    return JSON.parse(output) as { name: string; group: string; heartbeat?: { interval: string }; token: string }[];
  };
  assert.deepEqual(run(""), []);
  const endpoints = run("fixture");
  assert.deepEqual(endpoints.map(e => e.name), [...checks, "heartbeat"]);
  assert.ok(endpoints.every(e => e.group === "Web" && e.token === "fixture"));
  assert.deepEqual(endpoints.filter(e => e.heartbeat).map(e => [e.name, e.heartbeat?.interval]), [["heartbeat", "45m"]]);
  for (const name of checks) assert.ok(html.includes(`"web_${name}"`));
});
