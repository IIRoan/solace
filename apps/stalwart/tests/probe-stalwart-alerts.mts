/** Watch the plan's Discord alerts arrive at a local mock while mail cannot leave. Takes up to 45 minutes and an Enterprise licence. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { renderPlan } from "../../../.zeabur/solace-mail/stalwart-config/render-plan.mts";
import { CONFIG_DIR } from "./plan.mts";
import { CORE, getSession, jmapClient, MAIL, podman, waitUntil, withTarget } from "./probe-subject-search.mts";

const SUBMISSION = "urn:ietf:params:jmap:submission";
const SENDER = "noreply@solace.test";
const RECIPIENT = "probe@remote.invalid";
const SUBJECT = "solace alert probe";
const ADDRESS = "https://discord.com/api/webhooks/1/solace-test-token";
const LIMIT = 10;
// Stalwart counts its queue and checks its alerts every five minutes, so a change can take two rounds to show.
const CHECK_MS = 5 * 60_000;
const TWO_CHECKS_MS = 2 * CHECK_MS + 30_000;
const MOCK = `require("node:http").createServer((request, response) => {
  let body = "";
  request.on("data", (part) => (body += part)).on("end", () => {
    console.log(JSON.stringify({ path: request.url, body: JSON.parse(body) }));
    response.writeHead(204).end();
  });
}).listen(8080)`;

const { values } = parseArgs({ options: { image: { type: "string", default: "localhost/solace-test-stalwart" } } });
const { STALWART_TEST_LICENSE_KEY: license, STALWART_TEST_LICENSE_HOSTNAME: defaultHostname } = process.env;
assert.ok(license && defaultHostname, "Set STALWART_TEST_LICENSE_KEY to a trial licence and STALWART_TEST_LICENSE_HOSTNAME to a host name in its domain");

type Delivery = { path: string; body: { embeds: { title: string; description: string }[] } };

await withTarget(values.image, async ({ base, network, run, server }) => {
  const mock = `${network}-discord`;
  run(mock, {}, "--pull=missing", "--memory=96m", "--entrypoint=node", "cgr.dev/chainguard/node:latest", "-e", MOCK);
  const received = () => podman("logs", mock).split("\n").filter(Boolean).map((line): Delivery => JSON.parse(line));
  const backlog = () => received().filter(({ body }) => body.embeds[0].title === `[Solace Mail] Delivery queue above ${LIMIT} messages`);

  const admin = jmapClient(base, [CORE, "urn:stalwart:jmap"], "admin");
  const plan = renderPlan(readFileSync(join(CONFIG_DIR, "plan.ndjson"), "utf8"), { BUNNY_DNS_KEY: "unused", STALWART_DISCORD_WEBHOOK_URL: ADDRESS });
  const rewritten = { "mail-a.solace.internal": podman("exec", server, "hostname").trim(), "https://discord.com": `http://${mock}:8080` };
  const alerts = Object.entries(rewritten).reduce((text, [from, to]) => text.replaceAll(from, to), plan.trim().split("\n").at(-1) ?? "");
  const { notCreated } = (await admin(["x:Alert/set", { create: JSON.parse(alerts).value }]))[0];
  assert.equal(notCreated, undefined);
  await admin(
    ["x:SystemSettings/set", { update: { singleton: { defaultHostname } } }],
    ["x:Enterprise/set", { update: { singleton: { licenseKey: { "@type": "Value", secret: license } } } }],
    ["x:Tracer/set", { create: { log: { "@type": "Stdout", enable: true, level: "info" } } }],
  );
  const [{ created }] = await admin(["x:Action/set", { create: { reload: { "@type": "ReloadSettings" } } }]);
  const { warnings } = created?.reload as unknown as { warnings: object };
  assert.deepEqual(Object.keys(warnings).filter((warning) => warning.startsWith("Enterprise")), [], "licence refused");

  const { primaryAccounts } = await getSession(base);
  const accountId = primaryAccounts[MAIL];
  const jmap = jmapClient(base, [CORE, MAIL, SUBMISSION]);
  const [{ list: mailboxes }, { list: identities }] = await jmap(["Mailbox/get", { accountId }], ["Identity/get", { accountId }]);
  const drafts = mailboxes.find(({ role }) => role === "drafts")?.id ?? "";
  const send = async () => {
    const email = { mailboxIds: { [drafts]: true }, from: [{ email: SENDER }], to: [{ email: RECIPIENT }], subject: SUBJECT };
    const envelope = { mailFrom: { email: SENDER }, rcptTo: [{ email: RECIPIENT }] };
    const submission = { identityId: identities[0].id, emailId: "#email", envelope };
    const [, submitted] = await jmap(["Email/set", { accountId, create: { email } }], ["EmailSubmission/set", { accountId, create: { submission } }]);
    assert.ok(submitted.created?.submission, "submission refused");
  };
  const queue = async () => (await admin(["x:QueuedMessage/query", {}]))[0].ids;
  const fillQueue = async () => {
    for (let count = 0; count <= LIMIT; count++) await send();
    assert.ok((await queue()).length > LIMIT, "mail left although its relay is unreachable");
  };
  const alerted = (episodes: number) => waitUntil(() => assert.equal(backlog().length, episodes), TWO_CHECKS_MS);

  await fillQueue();
  console.log("Queue above its threshold and no mail can leave. Waiting for the alert.");
  await alerted(1);
  await sleep(TWO_CHECKS_MS);
  assert.equal(backlog().length, 1, "a sustained condition was reported again");
  console.log("One alert, and none after the next checks of the same condition.");
  await admin(["x:QueuedMessage/set", { destroy: await queue() }]);
  assert.deepEqual(await queue(), []);
  await sleep(TWO_CHECKS_MS);
  assert.equal(backlog().length, 1, "the recovery was reported as an alert");
  await fillQueue();
  await alerted(2);
  console.log("After the queue recovered, the next backlog was reported again.");

  const [{ path, body }] = backlog();
  assert.equal(path, new URL(ADDRESS).pathname);
  assert.match(body.embeds[0].description, new RegExp(`^Component: .+\\nMetric: queue\\.count is \\d+\\nThreshold: more than ${LIMIT} messages\\n`));
  const messages = JSON.stringify(received().map((delivery) => delivery.body));
  const { stdout, stderr } = spawnSync("podman", ["logs", server], { encoding: "utf8", maxBuffer: 2 ** 30 });
  const log = stdout + stderr;
  const deliveries = log.split("\n").filter((line) => line.includes("telemetry.alert-") && line.includes('type = "webhook"'));
  assert.ok(deliveries.length >= backlog().length, "the log has no line about the Discord alerts");
  for (const secret of ["solace-test-token", license]) assert.ok(!messages.includes(secret) && !log.includes(secret), "a credential was sent or logged");
  for (const text of ["@", SUBJECT]) assert.ok(!messages.includes(text) && !deliveries.join("\n").includes(text), "an alert or its log line holds mail data");
});
console.log("Discord gets one alert per episode while mail is down, and neither the alert nor its log line holds private data.");
