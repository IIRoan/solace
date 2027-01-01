/** Offline checks of the settings plan and the API key that applies it. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { renderPlan } from "../../../.zeabur/solace-mail/stalwart-config/render-plan.mts";
import { DEFAULT_MAX_MESSAGE_BYTES } from "../../../packages/calendar-core/src/mail-server-limits.ts";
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
    assert.doesNotMatch(readFileSync(join(CONFIG_DIR, "plan.ndjson"), "utf8"), /"(secret|privateKey)":(?!\{"@type":"EnvironmentVariable")/);
  });
});

describe("MailSizePlanTests", () => {
  // A sealed copy is one attachment of one message, so a lower limit on either would refuse what clients allow.
  it("a message has the same limit however it arrives, and one upload or attachment may fill it", () => {
    const { maxMessageSize: smtp } = planEntry<{ maxMessageSize: { else: string } }>("MtaStageData").value;
    const email = planEntry<{ maxMessageSize: number; maxAttachmentSize: number }>("Email").value;
    const { maxUploadSize } = planEntry<{ maxUploadSize: number }>("Jmap").value;
    const proxy = readFileSync(join(CONFIG_DIR, "../../../apps/backend/src/mail/proxy.rs"), "utf8");
    const [, relayed] = proxy.match(/const UPLOAD_LIMIT_BYTES: u64 = ([\d_]+);/) ?? [];
    const limits = [smtp.else, email.maxMessageSize, email.maxAttachmentSize, maxUploadSize, relayed?.replaceAll("_", "")];
    assert.deepEqual(limits.map(Number), Array(5).fill(DEFAULT_MAX_MESSAGE_BYTES));
  });
});

describe("AlertPlanTests", () => {
  type Alert = { enable: boolean; condition: { else: string }; eventAlert: object; channel: { "@type": string; format: string; url?: unknown; title: string; message: string } };
  type AlertOperation = { object: string; value: Record<string, Alert> };
  const VARIABLE = "STALWART_DISCORD_WEBHOOK_URL";
  const ADDRESS = "https://discord.com/api/webhooks/1/solace-test";
  const COMPARISON = /metric\('([\w.-]+)'\) > (\d+)/g;
  const QUEUE_LIMIT = " && metric('queue.count') < 1000000000";
  const REPLICA = /^system\('node_hostname'\) == '([\w.-]+)' && (.+)$/;
  const plan = readFileSync(join(CONFIG_DIR, "plan.ndjson"), "utf8");
  const alerts = Object.entries(planEntry<Record<string, Alert>>("Alert").value);
  const webhooks = alerts.filter(([, { channel }]) => channel["@type"] === "Webhook");
  const KEY = { BUNNY_DNS_KEY: "dns-key" };
  const render = (address?: string) => renderPlan(plan, { ...KEY, [VARIABLE]: address }).trim().split("\n");
  const rendered = (address?: string) => {
    const operation = render(address).map((line): AlertOperation => JSON.parse(line)).find(({ object }) => object === "Alert");
    return Object.entries(operation?.value ?? {});
  };

  // Stalwart accepts a quoted name without metric() but reads it as zero, so its alert would never fire.
  it("every alert is on and its condition reads its metrics", () => {
    for (const [id, { condition, enable }] of alerts) {
      assert.ok(enable, id);
      const comparisons = condition.else.replace(REPLICA, "$2").replace(/^\((.+)\)$/, "$1").replace(QUEUE_LIMIT, "");
      assert.equal(comparisons.replace(COMPARISON, "").replaceAll(" || ", ""), "", id);
    }
  });

  // A replica that delivers mail its peer queued can take its own count below zero, which reads as 2^64.
  it("a queue count below zero is not a backlog, a dozen waiting messages are", () => {
    const queue = alerts.filter(([, { condition }]) => condition.else.includes("queue.count"));
    assert.equal(queue.length, 3);
    for (const [id, { condition }] of queue) assert.ok(condition.else.endsWith(QUEUE_LIMIT), id);
    const limits = queue.map(([, { condition }]) => condition.else.match(/metric\('queue\.count'\) > (\d+)/)?.[1]);
    assert.deepEqual(limits, ["10", "10", "20"], "email, A and B must notice a stall at this mail volume");
  });

  // A takeover to the other database copy gives up to a few hundred errors and never needs anyone.
  it("a database takeover is no alert, any other store error is", () => {
    const store = alerts.filter(([, { condition }]) => condition.else.includes("store."));
    assert.equal(store.length, 3);
    for (const [id, { condition }] of store) {
      const limits = Object.fromEntries([...condition.else.matchAll(COMPARISON)].map(([, metric, limit]) => [metric, limit]));
      assert.deepEqual(limits, { "store.s3-error": "0", "store.unexpected-error": "0", "store.postgresql-error": "2000", "store.filesystem-error": "0" }, id);
    }
  });

  it("no two alerts match the same stored alert", () => {
    const { matchOn } = planEntry("Alert") as unknown as { matchOn: (keyof Alert)[] };
    const keys = alerts.map(([, alert]) => JSON.stringify(matchOn.map((property) => alert[property])));
    assert.equal(new Set(keys).size, alerts.length);
  });

  it("queue, delivery, store and memory alerts go to Discord and name their component, metrics and threshold", () => {
    const metrics = webhooks.map(([, { condition }]) => condition.else.match(/metric\('([\w.-]+)'\)/)?.[1]);
    assert.deepEqual(new Set(metrics), new Set(["queue.count", "delivery.active-connections", "store.s3-error", "server.memory"]));
    for (const [id, { condition, channel }] of webhooks) {
      assert.deepEqual(channel.url, { "@type": "EnvironmentVariable", variableName: VARIABLE }, id);
      assert.equal(channel.format, "discord", id);
      assert.match(channel.title, /^\[Solace Mail\] /, id);
      assert.match(channel.message, /^Component: .+\nMetric.*: .+\nThreshold: .+\n/, id);
      for (const [, metric, threshold] of condition.else.matchAll(COMPARISON)) {
        assert.ok(channel.message.includes(`${metric} is %{${metric}}%`), `${id} ${metric}`);
        assert.ok(channel.message.includes(`more than ${threshold}`), `${id} ${threshold}`);
      }
      assert.doesNotMatch(channel.title + channel.message, /@|https?:/, id);
    }
  });

  it("each replica has its own Discord alerts, which name it, and no two report the same condition", () => {
    const comparisons = ["stalwart-a", "stalwart-b"].map((name) => {
      const manifest = readFileSync(join(CONFIG_DIR, `../${name}/deployment.yaml`), "utf8");
      const [, hostname] = manifest.match(/name: STALWART_HOSTNAME\n\s+value: (\S+)/) ?? [];
      return webhooks.flatMap(([id, { condition, channel }]) => {
        const [, replica, comparison] = condition.else.match(REPLICA) ?? [];
        if (replica !== hostname) return [];
        assert.match(channel.message, new RegExp(`^Component: .+ ${name}\n`), id);
        return [comparison];
      });
    });
    assert.equal(comparisons.flat().length, webhooks.length);
    const [[queueA, ...ownA], [queueB, ...ownB]] = comparisons;
    assert.deepEqual(ownA, ownB);
    assert.notEqual(queueA, queueB, "both replicas would post the same alert about the queue they share");
    assert.equal(new Set(webhooks.map(([, { channel }]) => channel.title)).size, webhooks.length);
  });

  it("the webhook address comes from the environment and reaches only the Discord alerts", () => {
    assert.doesNotMatch(plan, /api\/webhooks/);
    const expected = alerts.map(([id, alert]) => (alert.channel.url ? [id, { ...alert, channel: { ...alert.channel, url: ADDRESS } }] : [id, alert]));
    assert.deepEqual(rendered(`${ADDRESS}\n`), expected);
    const others = plan.replace('{"@type":"EnvironmentVariable","variableName":"BUNNY_DNS_KEY"}', '{"@type":"Value","secret":"dns-key"}');
    assert.notEqual(others, plan);
    assert.deepEqual(render(ADDRESS).slice(0, -1), others.trim().split("\n").slice(0, -1));
    assert.equal(rendered(ADDRESS.replace("discord.com", "discordapp.com")).length, alerts.length);
  });

  it("without the address the email alerts and every other setting still apply", () => {
    const email = alerts.filter(([, { channel }]) => channel["@type"] === "Email");
    assert.equal(email.length, 5);
    for (const address of [undefined, "", "\n"]) assert.deepEqual(rendered(address), email);
    assert.equal(render().length, readPlan().length);
  });

  it("applies nothing without the DNS key", () => {
    for (const key of [undefined, "", "\n"]) assert.throws(() => renderPlan(plan, { BUNNY_DNS_KEY: key }), { message: "BUNNY_DNS_KEY is not set" });
  });

  it("refuses an address that is not a Discord webhook without repeating it", () => {
    for (const address of ["http://discord.com/api/webhooks/1/solace-test", "https://example.com/api/webhooks/1/solace-test", "https://discord.com.example.com/api/webhooks/1/solace-test", `${ADDRESS}?wait=true`]) {
      assert.throws(() => render(address), { message: `${VARIABLE} is not a Discord webhook address` });
    }
  });
});

describe("MailExchangerPlanTests", () => {
  type Settings = { mailExchangers: Record<string, { hostname: string }> };
  type Domain = { name: string; certificateManagement: { subjectAlternativeNames: Record<string, boolean> } };

  it("keeps local mail local and delivers remote mail to MX hosts from every replica alike", () => {
    const { route, connection } = planEntry<{ route: object; connection: object }>("MtaOutboundStrategy").value;
    assert.deepEqual(route, { match: { 0: { if: "is_local_domain(rcpt_domain)", then: "'local'" } }, else: "'mx'" });
    const strategies = Object.values(planEntry<Record<string, { name: string; ehloHostname: string }>>("MtaConnectionStrategy").value);
    const hosts = Object.values(planEntry<Settings>("SystemSettings").value.mailExchangers);
    assert.deepEqual(connection, { match: {}, else: "'solace-mx2'" });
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

  it("the HTTPS listener admits only public paths and no mailbox sign-in", () => {
    assert.equal(rule.else, "200");
    const conditions = Object.values(rule.match);
    assert.equal(conditions.length, 1);
    const { if: expression, then } = conditions[0];
    assert.equal(then, "404");
    assert.ok(expression.startsWith("listener == 'https' && (!("), expression);
    for (const path of [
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
    for (const path of ["/jmap", "/admin", "/login", "/api/principal", "/auth", "/account", "/oauth", "/device"]) {
      assert.ok(!expression.includes(`'${path}`), path);
    }
  });
});
