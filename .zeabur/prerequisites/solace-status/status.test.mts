import assert from "node:assert/strict";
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
  const html = readFileSync(new URL("./status.html", import.meta.url), "utf8");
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
