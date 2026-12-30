/** Apply the settings plan twice, as production does, on a fresh, outbound-isolated Stalwart container, and deliver a mail through its filter. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { renderPlan } from "../../../.zeabur/solace-mail/stalwart-config/render-plan.mts";
import { CONFIG_DIR, planEntry, readApiKey, readPlan } from "./plan.mts";
import { CORE, getSession, jmapClient, MAIL, PASSWORD, waitUntil, withTarget } from "./probe-subject-search.mts";

const FORBIDDEN = ["x:Account/get", "x:ApiKey/set", "x:Log/query", "x:Role/set", "Email/query", "Mailbox/get"];
const [CLI_IMAGE = "", RELOAD_IMAGE] = readFileSync(join(CONFIG_DIR, "deployment.yaml"), "utf8").match(/(?<=image: )ghcr\.io\/stalwartlabs\/cli:.+/g) ?? [];

const { values } = parseArgs({ options: { image: { type: "string", default: "localhost/solace-test-stalwart" } } });

await withTarget(values.image, async ({ base, network, server }) => {
  const cli = (login: Record<string, string>, args: string[], input = "") => {
    const variables = { HOME: "/tmp", STALWART_URL: `http://${server}:8080`, ...login };
    const env = Object.entries(variables).flatMap(([key, value]) => ["-e", `${key}=${value}`]);
    const sandbox = ["--rm", "-i", "--network", network, "--read-only", "--tmpfs=/tmp:mode=1777", "--cap-drop=all"];
    const result = spawnSync("podman", ["run", ...sandbox, ...env, CLI_IMAGE, ...args], { input, encoding: "utf8", timeout: 120_000 });
    assert.equal(result.status, 0, `Stalwart CLI ${args[0]} failed`);
    return result.stdout;
  };
  const apply = (login: Record<string, string>, plan: unknown[]) => {
    const input = plan.map((operation) => JSON.stringify(operation)).join("\n");
    const { done } = JSON.parse(cli(login, ["apply", "--stdin", "--json"], input).trim().split("\n").at(-1) ?? "");
    console.log(done);
    return done;
  };

  // Production already holds the Redis store and the DNS token that the plan leaves out.
  const dns = planEntry<Record<string, object>>("DnsServer");
  for (const [id, body] of Object.entries(dns.value)) dns.value[id] = { ...body, secret: { "@type": "Value", secret: PASSWORD } };
  const credentials = { 0: { "@type": "Password", secret: PASSWORD } };
  const operator = { "@type": "User", name: "operator", domainId: "#domain", roles: { "@type": "Admin" }, credentials };
  apply({ STALWART_USER: "admin", STALWART_PASSWORD: PASSWORD }, [
    { "@type": "update", object: "InMemoryStore", value: { "@type": "Redis", url: "redis://127.0.0.1:6379" } },
    dns,
    { "@type": "upsert", object: "Domain", matchOn: ["name"], value: { domain: { name: "solace.test" } } },
    { "@type": "upsert", object: "Account", matchOn: ["name"], value: { operator } },
  ]);

  // The pod network in the key's definition is not the one podman uses.
  const key = JSON.stringify({ ...readApiKey(), allowedIps: {} });
  const administrator = { STALWART_USER: "operator@solace.test", STALWART_PASSWORD: PASSWORD };
  const runbook = readFileSync(join(CONFIG_DIR, "../../prerequisites/README.md"), "utf8");
  const unresolved = runbook.match(/solace_stalwart_cli snapshot --allow-unresolved ([A-Za-z,]+)/)?.[1];
  assert.ok(unresolved, "missing operator snapshot command");
  const objects = [...new Set(readPlan().map(({ object }) => object))].sort();
  const snapshot = cli(administrator, ["snapshot", "--allow-unresolved", unresolved, ...objects]);
  assert.ok(snapshot.includes('"SystemSettings"'), "operator snapshot omitted system settings");
  const [STALWART_TOKEN] = cli(administrator, ["create", "ApiKey", "--stdin"], key).match(/(?<=Secret: )\S+/) ?? [""];

  // Creating an ACME provider contacts Let's Encrypt.
  const settings = (webhook?: string) => {
    const rendered = renderPlan(readFileSync(join(CONFIG_DIR, "plan.ndjson"), "utf8"), { BUNNY_DNS_KEY: PASSWORD, STALWART_DISCORD_WEBHOOK_URL: webhook });
    const plan: ReturnType<typeof readPlan> = rendered.trim().split("\n").map((line) => JSON.parse(line));
    const domain = plan.find(({ object }) => object === "Domain");
    for (const body of Object.values(domain?.value ?? {})) body.certificateManagement = { "@type": "Manual" };
    return plan.filter(({ object }) => object !== "AcmeProvider");
  };
  const emailOnly = settings();
  const plan = settings("https://discord.com/api/webhooks/1/solace-test");
  const alerts = (operations: typeof plan) => Object.keys(operations.find(({ object }) => object === "Alert")?.value ?? {}).length;
  const discordAlerts = alerts(plan) - alerts(emailOnly);

  assert.equal(CLI_IMAGE, RELOAD_IMAGE);
  assert.equal(apply({ STALWART_TOKEN }, emailOnly).failed, 0);
  assert.equal(apply({ STALWART_TOKEN }, plan).created, discordAlerts, "setting the webhook must only add the Discord alerts");
  cli({ STALWART_TOKEN }, ["create", "Action/ReloadSettings", "--json", "{}"]);
  const { created, destroyed, failed } = apply({ STALWART_TOKEN }, plan);
  assert.deepEqual({ created, destroyed, failed }, { created: 0, destroyed: 0, failed: 0 }, "applying the plan again must change nothing");
  assert.equal(apply({ STALWART_TOKEN }, emailOnly).destroyed, discordAlerts, "removing the webhook must restore the email alerts alone");

  // The address a mail was delivered to decides the masked address warning, so mail from outside may not bring its own note.
  const recipient = "operator+note@solace.test";
  const forged = ["From: sender@remote.invalid", "To: undisclosed-recipients:;", "Subject: note", "X-Original-To: forged@solace.test", "", "Probe.", ""].join("\r\n");
  const smtp = [`smtp://${server}:25/mail.remote.invalid`, "--mail-from", "sender@remote.invalid", "--mail-rcpt", recipient, "--upload-file", "-"];
  const sent = spawnSync("podman", ["exec", "-i", server, "curl", "-sS", ...smtp], { input: forged, encoding: "utf8", timeout: 60_000 });
  assert.equal(sent.status, 0, `delivery failed: ${sent.stderr}`);
  const accountId = (await getSession(base, "operator@solace.test")).primaryAccounts[MAIL];
  const jmap = jmapClient(base, [CORE, MAIL, "urn:stalwart:jmap"], "operator@solace.test");
  const property = "header:X-Original-To:asRaw:all";
  const [delivered] = await waitUntil(async () => {
    const [, { list }] = await jmap(
      ["Email/query", { accountId, filter: { subject: "note" } }],
      ["Email/get", { accountId, "#ids": { resultOf: "0", name: "Email/query", path: "/ids" }, properties: [property] }],
    );
    assert.equal(list.length, 1);
    return list;
  });
  assert.deepEqual((delivered[property] as string[]).map((value) => value.trim().replace(/^<|>$/g, "")), [recipient], "an outside sender chose the noted address");

  const addresses = Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`masked${index}`, {}]));
  const [masked] = await jmap(["x:MaskedEmail/set", { accountId, create: addresses }]);
  assert.equal(Object.keys(masked.created ?? {}).length, 100);
  assert.deepEqual(Object.values(masked.notCreated ?? {}).map(({ type }) => type), ["overQuota"]);

  for (const method of FORBIDDEN) {
    const response = await fetch(`${base}/jmap/`, {
      method: "POST",
      headers: { Authorization: `Bearer ${STALWART_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ using: [CORE, MAIL, "urn:stalwart:jmap"], methodCalls: [[method, {}, "0"]] }),
    });
    const { methodResponses }: { methodResponses: [string, { type?: string }][] } = await response.json();
    const [[name, result]] = methodResponses;
    assert.deepEqual([name, result.type], ["error", "forbidden"], method);
  }
});
console.log("The plan applies with its own key, applying it again changes nothing, and outside mail cannot forge the noted address.");
