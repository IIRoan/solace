/** Apply the settings plan twice, as production does, on a fresh, outbound-isolated Stalwart container. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { CONFIG_DIR, planEntry, readApiKey, readPlan } from "./plan.mts";
import { CORE, getSession, jmapClient, MAIL, PASSWORD, waitUntil, withTarget } from "./probe-subject-search.mts";

const FORBIDDEN = ["x:Account/get", "x:ApiKey/set", "x:Log/query", "x:Role/set", "Email/query", "Mailbox/get"];
const [CLI_IMAGE = "", RELOAD_IMAGE] = readFileSync(join(CONFIG_DIR, "deployment.yaml"), "utf8").match(/(?<=image: ).+/g) ?? [];

const { values } = parseArgs({ options: { image: { type: "string", default: "localhost/solace-test-stalwart" } } });

/** Local submission has no inbound authentication result. Only the server may set the system marker. */
async function probeSystemMail(base: string) {
  const accountId = (await getSession(base)).primaryAccounts[MAIL];
  const jmap = jmapClient(base, [CORE, MAIL, "urn:ietf:params:jmap:submission"]);
  const [boxes, identities] = await jmap(["Mailbox/get", { accountId }], ["Identity/get", { accountId }]);
  const box = (role: string) => boxes.list.find((item) => item.role === role)?.id ?? "";
  const sender = "noreply@solace.test";
  const marker = "header:X-Solace-System:asText:all";
  for (const from of [sender, "other@solace.test"]) {
    const subject = from === sender ? "System marker" : "Different author";
    const email = {
      mailboxIds: { [box("drafts")]: true }, keywords: { $draft: true },
      from: [{ email: from }], to: [{ email: sender }], subject,
      "header:X-Solace-System:asText": "supplied",
      textBody: [{ partId: "t", type: "text/plain" }], bodyValues: { t: { value: "Local delivery" } },
    };
    const envelope = { mailFrom: { email: sender }, rcptTo: [{ email: sender }] };
    const submission = { identityId: identities.list[0].id, emailId: "#email", envelope };
    const [, sent] = await jmap(
      ["Email/set", { accountId, create: { email } }],
      ["EmailSubmission/set", { accountId, create: { submission }, onSuccessDestroyEmail: ["#submission"] }],
    );
    assert.ok(sent.created?.submission);
    const ids = await waitUntil(async () => {
      const [found] = await jmap(["Email/query", { accountId, filter: { inMailbox: box("inbox"), subject } }]);
      assert.equal(found.ids.length, 1);
      return found.ids;
    });
    const [delivered] = await jmap(["Email/get", { accountId, ids, properties: [marker] }]);
    assert.deepEqual(delivered.list[0][marker] ?? [], from === sender ? ["noreply"] : []);
  }
}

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

  // Use only the DATA-stage rules with the isolated test server's domain before applying the full plan.
  const scripts = planEntry<Record<string, { contents: string }>>("SieveSystemScript");
  const submission = scripts.value["solace-submission"];
  submission.contents = submission.contents.replaceAll("solace.onl", "solace.test");
  assert.equal(apply({ STALWART_TOKEN }, [scripts, planEntry("MtaStageData")]).failed, 0);
  cli({ STALWART_TOKEN }, ["create", "Action/ReloadSettings", "--json", "{}"]);
  await probeSystemMail(base);

  // Creating an ACME provider contacts Let's Encrypt.
  const plan = readPlan().filter(({ object }) => object !== "AcmeProvider");
  const domain = plan.find(({ object }) => object === "Domain");
  for (const body of Object.values(domain?.value ?? {})) body.certificateManagement = { "@type": "Manual" };

  assert.equal(CLI_IMAGE, RELOAD_IMAGE);
  assert.equal(apply({ STALWART_TOKEN }, plan).failed, 0);
  cli({ STALWART_TOKEN }, ["create", "Action/ReloadSettings", "--json", "{}"]);
  const { created, destroyed, failed } = apply({ STALWART_TOKEN }, plan);
  assert.deepEqual({ created, destroyed, failed }, { created: 0, destroyed: 0, failed: 0 }, "applying the plan again must change nothing");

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
console.log("The plan applies with its own key, and applying it again changes nothing.");
