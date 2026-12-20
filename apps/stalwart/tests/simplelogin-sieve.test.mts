/** Offline checks that the SimpleLogin DATA-stage script in the plan stays safe. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { ROOT } from "./gate-helpers.mts";
import { planEntry } from "./plan.mts";

const SOURCE = readFileSync(join(ROOT, "stalwart/sieve/solace-simplelogin.sieve"), "utf8");

describe("SimpleLoginSieveTest", () => {
  it("plan contents match source", () => {
    const { value } = planEntry<Record<string, { isActive: boolean; contents: string }>>("SieveSystemScript");
    const script = value["solace-simplelogin"];
    const source = SOURCE.trim();
    assert.equal(script.isActive, true);
    assert.equal(script.contents, source, `plan is stale, set contents to:\n${JSON.stringify(source)}`);
  });

  it("markers are stripped before any condition", () => {
    const firstIf = SOURCE.indexOf("\nif ");
    for (const header of ["X-Solace-SimpleLogin", "X-Solace-Original-From", "X-Solace-System"]) {
      const position = SOURCE.indexOf(`deleteheader "${header}";`);
      assert.ok(position >= 0 && position < firstIf, header);
    }
  });

  it("keeps the authenticated submission script in sync with the plan", () => {
    const { value } = planEntry<Record<string, { isActive: boolean; contents: string }>>("SieveSystemScript");
    const script = value["solace-submission"];
    const source = readFileSync(join(ROOT, "stalwart/sieve/solace-submission.sieve"), "utf8").trim();
    assert.equal(script.isActive, true);
    assert.equal(script.contents, source);
    const strip = source.indexOf('deleteheader "X-Solace-System";');
    assert.ok(strip >= 0 && strip < source.indexOf("\nif "));
  });

  it("keeps inbound forwarding separate from local submissions", () => {
    const stage = planEntry<{ script: unknown }>("MtaStageData");
    assert.equal(stage["@type"], "update");
    assert.deepEqual(stage.value.script, {
      else: "false",
      match: {
        "0": { if: "local_port == 25", then: "'solace-simplelogin'" },
        "1": { if: "local_port == 0", then: "'solace-submission'" },
      },
    });
  });
});
