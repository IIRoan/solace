/** Exercise the delivery-time verifier in a disposable mail server with its own DNS records. */
import assert from "node:assert/strict";
import { parseArgs } from "node:util";

import { CORE, getSession, jmapClient, MAIL, PASSWORD, podman, waitUntil, withTarget } from "./probe-subject-search.mts";

const { values } = parseArgs({ options: { image: { type: "string", default: "localhost/solace-test-stalwart" } } });
const RECIPIENT = "noreply@solace.test";
const AUTH = "header:Authentication-Results:asText:all";

await withTarget(values.image, async ({ base, server }) => {
  const admin = jmapClient(base, [CORE, "urn:stalwart:jmap"], "admin");
  const [domains] = await admin(["x:Domain/get", { properties: ["name", "dnsZoneFile"] }]);
  const zone = domains.list.find((domain) => domain.name === "solace.test")?.dnsZoneFile;
  assert.equal(typeof zone, "string");

  // Give the resolver the disposable domain's actual public keys. The second test
  // domain has an enforcing policy too, but no published key for its signatures.
  const records = ["--txt-record=_dmarc.solace.test,v=DMARC1; p=reject", "--txt-record=_dmarc.example.com,v=DMARC1; p=reject"];
  for (const [, host, raw] of String(zone).matchAll(/^(\S+\._domainkey\.solace\.test)\. IN TXT (\([^)]*\)|"[^"]*")/gm)) {
    const chunks = Array.from(raw.matchAll(/"([^"]+)"/g), (part) => part[1]);
    records.push(`--txt-record=${host},${chunks.join(",")}`);
  }
  assert.ok(records.length > 2, "expected test DKIM public keys");
  podman("exec", "-d", server, "dnsmasq", "--no-daemon", "--conf-file=/dev/null", "--no-resolv", "--no-hosts",
    "--bind-interfaces", "--listen-address=127.0.0.1", "--port=15353", "--local=/#/", ...records);

  const resolver = { "@type": "Custom", servers: { 0: { address: "127.0.0.1", port: 15353, protocol: "udp" } } };
  const account = (domain: string) => ({
    "@type": "User", name: "person", domainId: domains.list.find((entry) => entry.name === domain)?.id,
    roles: { "@type": "User" }, credentials: { 0: { "@type": "Password", secret: PASSWORD } },
  });
  const [settings, users, reload] = await admin(
    ["x:DnsResolver/set", { update: { singleton: resolver } }],
    ["x:Account/set", { create: { person: account("solace.test"), other: account("example.com") } }],
    ["x:Action/set", { create: { reload: { "@type": "ReloadSettings" } } }],
  );
  assert.ok(settings.updated && "singleton" in settings.updated);
  assert.ok(users.created?.person && users.created?.other);
  assert.ok(reload.created?.reload);

  const inbox = jmapClient(base, [CORE, MAIL]);
  const accountId = (await getSession(base)).primaryAccounts[MAIL];
  const [mailboxes] = await inbox(["Mailbox/get", { accountId }]);
  const inboxId = mailboxes.list.find((item) => item.role === "inbox")?.id;
  assert.ok(inboxId);

  async function deliver(sender: string, subject: string, from = sender, mixed = false) {
    const send = jmapClient(base, [CORE, MAIL, "urn:ietf:params:jmap:submission"], sender);
    const id = (await getSession(base, sender)).primaryAccounts[MAIL];
    const [boxes, identities] = await send(["Mailbox/get", { accountId: id }], ["Identity/get", { accountId: id }]);
    const drafts = boxes.list.find((item) => item.role === "drafts")?.id;
    assert.ok(drafts);
    const to = [{ email: RECIPIENT }];
    if (mixed) to.push({ email: "outside@example.invalid" }); // The test server blackholes remote recipients.
    const email = {
      mailboxIds: { [drafts]: true }, keywords: { $draft: true }, from: [{ email: from }], to, subject,
      "header:Authentication-Results:asText": "original.invalid; dmarc=pass header.from=solace.test policy.dmarc=reject",
      textBody: [{ partId: "t", type: "text/plain" }], bodyValues: { t: { value: "Synthetic delivery" } },
    };
    const envelope = { mailFrom: { email: sender }, rcptTo: to };
    const submission = { identityId: identities.list[0].id, emailId: "#email", envelope };
    const [, sent] = await send(
      ["Email/set", { accountId: id, create: { email } }],
      ["EmailSubmission/set", { accountId: id, create: { submission }, onSuccessDestroyEmail: ["#submission"] }],
    );
    assert.ok(sent.created?.submission, subject);
    const ids = await waitUntil(async () => {
      const [found] = await inbox(["Email/query", { accountId, filter: { inMailbox: inboxId, subject } }]);
      assert.equal(found.ids.length, 1, subject);
      return found.ids;
    });
    const [received] = await inbox(["Email/get", { accountId, ids, properties: [AUTH] }]);
    const results = received.list[0][AUTH];
    assert.ok(Array.isArray(results) && results[0]?.startsWith("mail.solace.test;"), subject);
    return String(results[0]);
  }

  for (const header of [
    await deliver(RECIPIENT, "System delivery"),
    await deliver("person@solace.test", "Ordinary sender"),
    await deliver("person@solace.test", "Mixed destinations", "person@solace.test", true),
  ]) {
    assert.match(header, /dkim=pass header.d=solace\.test/);
    assert.match(header, /dmarc=pass header.from=solace\.test policy.dmarc=reject/);
    assert.doesNotMatch(header, /spf=pass/);
  }
  assert.match(await deliver("person@solace.test", "Different author", RECIPIENT), /; none$/);
  const missingKey = await deliver("person@example.com", "Unpublished key");
  assert.doesNotMatch(missingKey, /dmarc=pass/);
  assert.match(missingKey, /dmarc=fail/);
});
console.log("Internal DMARC checked for system mail, personal mail, mixed recipients, a different author and a missing key.");
