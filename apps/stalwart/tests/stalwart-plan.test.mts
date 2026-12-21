/** Offline checks of the settings plan and the API key that applies it. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { CONFIG_DIR, planEntry, readApiKey, readPlan } from "./plan.mts";

/** What the CLI needs for each repeatable operation; a plan that is applied again and again uses no other. */
const VERBS: Record<string, string[]> = {
  update: ["Update"],
  upsert: ["Get", "Query", "Create", "Update"],
  reconcile: ["Get", "Query", "Create", "Update", "Destroy"],
};

describe("StalwartPlanTests", () => {
  it("its key holds exactly the permissions the plan and the reload need", () => {
    const needed = new Set(["authenticate", "sysActionCreate", "actionReloadSettings"]);
    for (const { "@type": type, object } of readPlan()) {
      assert.ok(type in VERBS, `${type} ${object} cannot be repeated`);
      for (const verb of VERBS[type]) needed.add(`sys${object}${verb}`);
    }
    const permissions = Object.fromEntries([...needed].map((permission) => [permission, true]));
    assert.deepEqual(readApiKey().permissions, { "@type": "Replace", permissions });
  });

  it("it holds no secret values", () => {
    assert.doesNotMatch(readFileSync(join(CONFIG_DIR, "plan.ndjson"), "utf8"), /"(secret|privateKey)":/);
  });
});

describe("MailExchangerPlanTests", () => {
  type Settings = { mailExchangers: Record<string, { hostname: string }> };
  type Domain = { name: string; certificateManagement: { subjectAlternativeNames: Record<string, boolean> } };

  it("keeps local mail local and delivers remote mail to MX hosts with each worker's public greeting", () => {
    const { route, connection } = planEntry<{ route: object; connection: object }>("MtaOutboundStrategy").value;
    assert.deepEqual(route, { match: { 0: { if: "is_local_domain(rcpt_domain)", then: "'local'" } }, else: "'mx'" });
    const strategies = Object.values(planEntry<Record<string, { name: string; ehloHostname: string }>>("MtaConnectionStrategy").value);
    const hosts = Object.values(planEntry<Settings>("SystemSettings").value.mailExchangers);
    assert.deepEqual(connection, {
      match: { 0: { if: "system('node_hostname') == 'mail-b.solace.internal'", then: "'solace-mx2'" } },
      else: "'solace-mx'",
    });
    assert.deepEqual(Object.fromEntries(strategies.map(({ name, ehloHostname }) => [name, ehloHostname])), {
      "solace-mx": hosts[0].hostname,
      "solace-mx2": hosts[1].hostname,
    });
  });

  it("the ACME provider uses a bare email address for certificate notices", () => {
    const providers = planEntry<Record<string, { contact: Record<string, boolean> }>>("AcmeProvider").value;
    assert.deepEqual(Object.values(providers).map(({ contact }) => contact), [{ "postmaster@solace.onl": true }]);
  });

  it("both MX hosts are published and named in the certificate", () => {
    const hosts = Object.values(planEntry<Settings>("SystemSettings").value.mailExchangers).map(({ hostname }) => hostname);
    assert.deepEqual(hosts, ["mx.solace.onl", "mx2.solace.onl"]);
    const [{ name, certificateManagement }] = Object.values(planEntry<Record<string, Domain>>("Domain").value);
    const names = Object.keys(certificateManagement.subjectAlternativeNames);
    for (const host of hosts) assert.ok(names.includes(host.replace(`.${name}`, "")), host);
  });
});

describe("RestrictedHttpsListenerPlanTests", () => {
  type Listener = { name: string; protocol: string; useTls: boolean; implicitTls: boolean; bind: Record<string, boolean> };
  type Http = { allowedEndpoints: { else: string; match: Record<string, { if: string; then: string }> } };
  const listeners = Object.values(planEntry<Record<string, Listener>>("NetworkListener").value);
  const rule = planEntry<Http>("Http").value.allowedEndpoints;

  it("Stalwart terminates the passthrough TLS itself", () => {
    const https = listeners.find(({ name }) => name === "https");
    assert.equal(https?.protocol, "http");
    assert.equal(https?.useTls, true);
    assert.equal(https?.implicitTls, true);
    assert.deepEqual(https?.bind, { "[::]:8443": true });
    assert.equal(listeners.find(({ name }) => name === "http")?.useTls, false);
  });

  it("the HTTPS listener admits only public paths", () => {
    assert.equal(rule.else, "200");
    const conditions = Object.values(rule.match);
    assert.equal(conditions.length, 1);
    const { if: expression, then } = conditions[0];
    assert.equal(then, "404");
    assert.ok(expression.startsWith("listener == 'https' && (!("), expression);
    for (const path of [
      "'/jmap'",
      "'/jmap/'",
      "'/.well-known/'",
      "'/api/discover'",
      "'/mail/config-v1.1.xml'",
      "'/autodiscover/autodiscover.xml'",
      "'/autodiscover/autodiscover.json'",
    ]) {
      assert.ok(expression.includes(path), path);
    }
    for (const unsafe of ["'/../'", "'/./'", "'//'", "'%2e'", "'%2E'", "'%2f'", "'%2F'"]) {
      assert.ok(expression.includes(`contains(url, ${unsafe})`), unsafe);
    }
    for (const path of ["/admin", "/login", "/api/principal", "/auth", "/account", "/oauth", "/device"]) {
      assert.ok(!expression.includes(`'${path}`), path);
    }
  });
});
