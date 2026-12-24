/** Prove where new mail lands with sender lists, rules and an auto-reply, on a disposable server that no mail app is connected to. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { parseArgs } from "node:util";

import { generateKey } from "openpgp";

import {
  buildMailFiltersGetCalls,
  confirmMailFiltersSet,
  MAIL_FILTERS_USING,
  type MailFilterChange,
  type MailFilters,
  onlyInMailFilterState,
  parseMailFilterFolders,
  parseMailFilters,
  remainingMailFilterCalls,
} from "../../../packages/calendar-core/src/mail-filters.ts";
import { type MailRule } from "../../../packages/calendar-core/src/mail-rules.ts";
import type { JmapMethodCallLike } from "../../../packages/calendar-core/src/mail-server-policy.ts";
import { planEntry } from "./plan.mts";
import { CORE, getSession, jmapClient, MAIL, PASSWORD, podman, waitUntil, withTarget } from "./probe-subject-search.mts";

const { values } = parseArgs({ options: { image: { type: "string", default: "localhost/solace-test-stalwart" } } });
const USER = "alex@solace.test";
const PLUS = "alex+receipts@solace.test";
const STALWART = "urn:stalwart:jmap";
const CONTENT_TYPE = "header:Content-Type:asText";
/** The spam filter's built-in "subject in capitals" test is what marks this probe's mail as spam. */
const SPAM = "CHEAP WATCHES FOR YOU TODAY";
const RULE: MailRule = { from: [], to: [], mailingList: null, moveTo: null, markRead: false };

type Delivery = { from: string; envelope?: string; to?: string; subject: string; headers?: string[]; signed?: boolean };
type Landed = { folder: string; read: boolean; encrypted: boolean; from: string };

/** Signs a message the way SimpleLogin does, with a key only this probe's DNS server publishes. */
const simpleLoginKey = generateKeyPairSync("ed25519");
function dkimSignature(headers: string[], body: string): string {
  const names = headers.map((header) => header.slice(0, header.indexOf(":")).toLowerCase()).join(":");
  const bodyHash = createHash("sha256").update(body).digest("base64");
  const unsigned = `DKIM-Signature: v=1; a=ed25519-sha256; c=simple/simple; d=simplelogin.co; s=probe; h=${names}; bh=${bodyHash}; b=`;
  const signed = [...headers, unsigned].join("\r\n");
  return unsigned + sign(null, createHash("sha256").update(signed).digest(), simpleLoginKey.privateKey).toString("base64");
}

await withTarget(values.image, async ({ base, server }) => {
  const publicKey = simpleLoginKey.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
  const senders = ["shop.test", "news.shop.test", "spam.test", "other.test", "simplelogin.co"];
  podman(
    "exec", "-d", server, "dnsmasq", "--no-daemon", "--conf-file=/dev/null", "--no-resolv", "--no-hosts",
    "--bind-interfaces", "--listen-address=127.0.0.1", "--port=15353", "--local=/#/",
    `--txt-record=probe._domainkey.simplelogin.co,v=DKIM1; k=ed25519; p=${publicKey}`,
    ...senders.flatMap((domain) => [
      `--host-record=${domain},127.0.0.1`,
      `--txt-record=${domain},v=spf1 ip4:127.0.0.1 -all`,
      `--txt-record=_dmarc.${domain},v=DMARC1; p=quarantine`,
    ]),
  );

  const admin = jmapClient(base, [CORE, STALWART], "admin");
  const [domains, throttles] = await admin(
    ["x:Domain/get", { properties: ["name"] }],
    ["x:MtaInboundThrottle/get", { properties: ["id"] }],
  );
  const domainId = domains.list.find((domain) => domain.name === "solace.test")?.id;
  const account = (name: string) => ({
    "@type": "User", name, domainId, roles: { "@type": "User" },
    credentials: { 0: { "@type": "Password", secret: PASSWORD } },
  });
  const simpleLogin = planEntry<Record<string, object>>("SieveSystemScript").value["solace-simplelogin"];
  const { script } = planEntry<{ script: object }>("MtaStageData").value;
  const prepared = await admin(
    ["x:DnsResolver/set", { update: { singleton: { "@type": "Custom", servers: { 0: { address: "127.0.0.1", port: 15353, protocol: "udp" } } } } }],
    ["x:SpamTag/set", { create: { capitals: { "@type": "Score", tag: "SUBJ_ALL_CAPS", score: 20 } } }],
    ["x:SenderAuth/set", { update: { singleton: planEntry("SenderAuth").value } }],
    ["x:SieveSystemScript/set", { create: { simpleLogin } }],
    ["x:MtaStageData/set", { update: { singleton: { script } } }],
    ["x:Account/set", { create: { alex: account("alex"), friend: account("friend"), blocked: account("blocked") } }],
    // The default limits hold back a sender after 25 messages, fewer than this probe delivers.
    ["x:MtaInboundThrottle/set", { destroy: throttles.list.map(({ id }) => id) }],
    ["x:Action/set", { create: { reload: { "@type": "ReloadSettings" } } }],
  );
  for (const result of prepared) assert.deepEqual({ ...result.notCreated, ...result.notUpdated }, {});

  // Everything from here on is what a signed-in user's own app may do.
  const accountId = (await getSession(base, USER)).primaryAccounts[MAIL];
  const filters = jmapClient(base, MAIL_FILTERS_USING, USER);
  const mail = jmapClient(base, [CORE, MAIL], USER);
  const run = async (calls: JmapMethodCallLike[]): Promise<JmapMethodCallLike[]> => {
    const results = await filters(...calls);
    return calls.map(([method, , id], index) => [method, { ...results[index] }, id]);
  };
  const load = async () => {
    const answers = await run(buildMailFiltersGetCalls(accountId));
    return parseMailFilters(answers, parseMailFilterFolders(answers).list);
  };
  const change = async (next: MailFilterChange, current?: MailFilters): Promise<MailFilters> => {
    let stored = current ?? await load();
    for (let ruleSaved = false; ; ruleSaved = next.type !== "sender") {
      const [calls] = remainingMailFilterCalls(accountId, stored, next, ruleSaved);
      if (!calls) return stored;
      assert.ok(!ruleSaved, "a saved rule leaves nothing to save");
      assert.ok(confirmMailFiltersSet(calls, await run(onlyInMailFilterState(accountId, stored.state, calls))));
      stored = await load();
    }
  };
  const addRule = async (rule: Partial<MailRule>) =>
    (await change({ type: "saveRule", id: null, rule: { ...RULE, ...rule } })).rules.at(-1)?.id ?? "";
  const editRule = async (id: string, rule: Partial<MailRule>) => {
    const opened = (await load()).rules.find((entry) => entry.id === id)?.rule;
    assert.ok(opened);
    await change({ type: "saveRule", id, rule: { ...RULE, ...rule }, opened });
  };

  const createFolder = async (name: string) => {
    const [created] = await mail(["Mailbox/set", { accountId, create: { folder: { name } } }]);
    return created.created?.folder.id ?? "";
  };
  const receipts = await createFolder("enc1.receipts");
  const shop = await createFolder("enc1.shop");
  const [boxes] = await mail(["Mailbox/get", { accountId }]);
  const sent = boxes.list.find(({ role }) => role === "sent")?.id ?? "";
  const folderNames = new Map(boxes.list.map(({ id, role }) => [id, String(role ?? (id === receipts ? "receipts" : "shop"))]));

  const send = ({ from, envelope = /<([^>]+)>/.exec(from)?.[1] ?? from, to = USER, subject, headers = [], signed }: Delivery) => {
    const lines = [
      `From: ${from}`, `To: ${to}`, `Subject: ${subject}`, `Message-ID: <${randomUUID()}@mail.shop.test>`,
      `Date: ${new Date().toUTCString()}`, "MIME-Version: 1.0", ...headers,
    ];
    const body = "Synthetic delivery\r\n";
    const message = [...(signed ? [dkimSignature(lines, body)] : []), ...lines, "", body].join("\r\n");
    const { status, stderr } = spawnSync(
      "podman",
      ["exec", "-i", server, "curl", "-sS", "--max-time", "30", "smtp://127.0.0.1:25/mail.shop.test", "--mail-from", envelope, "--mail-rcpt", to, "-T", "-"],
      { input: message, encoding: "utf8" },
    );
    assert.equal(status, 0, stderr);
  };
  /** Delivers over SMTP, then reads where each message landed and empties the mailbox. */
  const deliver = async (...messages: Delivery[]): Promise<Landed[]> => {
    for (const message of messages) send(message);
    const list = await waitUntil(async () => {
      const [found] = await mail(["Email/query", { accountId, filter: { inMailboxOtherThan: [sent] } }]);
      assert.equal(found.ids.length, messages.length);
      const [emails] = await mail(["Email/get", { accountId, ids: found.ids, properties: ["subject", "from", "mailboxIds", "keywords", CONTENT_TYPE] }]);
      return emails.list as { id: string; subject: string; from: { email: string }[]; mailboxIds: object; keywords: Record<string, boolean>; [CONTENT_TYPE]: string | null }[];
    });
    await mail(["Email/set", { accountId, destroy: list.map(({ id }) => id) }]);
    return messages.map(({ subject }) => {
      const email = list.find((entry) => entry.subject === subject);
      assert.ok(email, subject);
      return {
        folder: Object.keys(email.mailboxIds).map((id) => folderNames.get(id) ?? id).join("+"),
        read: email.keywords.$seen === true,
        encrypted: email[CONTENT_TYPE]?.includes("multipart/encrypted") ?? false,
        from: email.from[0].email,
      };
    });
  };
  const folders = async (...messages: Delivery[]) => (await deliver(...messages)).map(({ folder }) => folder);

  // Sender lists: before, with conflicting entries, and after removing them.
  const people: Delivery[] = [
    { from: "eve@shop.test", subject: "one" },
    { from: "orders@shop.test", subject: "two" },
    { from: "letter@news.shop.test", subject: "three" },
    { from: "orders@shop.test", subject: SPAM },
  ];
  assert.deepEqual(await folders(...people), ["inbox", "inbox", "inbox", "junk"], "without entries");
  await change({ type: "sender", entry: "@shop.test", list: "blocked" });
  assert.deepEqual(await folders(...people), ["junk", "junk", "junk", "junk"], "blocked domain, subdomain included");
  await change({ type: "sender", entry: "orders@shop.test", list: "allowed" });
  assert.deepEqual(await folders(...people), ["junk", "inbox", "junk", "inbox"], "allowed address in a blocked domain");
  await change({ type: "sender", entry: "@shop.test", list: "allowed" });
  await change({ type: "sender", entry: "eve@shop.test", list: "blocked" });
  await change({ type: "sender", entry: "@news.shop.test", list: "blocked" });
  assert.deepEqual(await folders(...people), ["junk", "inbox", "inbox", "inbox"], "blocked address and subdomain in an allowed domain");
  const listed = await load();
  assert.deepEqual(listed.blocked.map(({ address }) => address), ["@news.shop.test", "eve@shop.test"]);
  assert.deepEqual(listed.allowed.map(({ address }) => address), ["@shop.test", "orders@shop.test"]);
  // Allowing needs a verified sender: nothing vouches for the domain this one claims.
  await change({ type: "sender", entry: "@unverified.test", list: "allowed" });
  assert.deepEqual(await folders({ from: "x@unverified.test", envelope: "x@other.test", subject: SPAM }), ["junk"], "unverified sender");
  for (const entry of ["@unverified.test", "@shop.test", "@news.shop.test", "eve@shop.test", "orders@shop.test"]) {
    await change({ type: "sender", entry, list: null });
  }
  assert.deepEqual(await folders(...people), ["inbox", "inbox", "inbox", "junk"], "after removing every entry");

  // A write from filters another device has changed since does nothing, whether it adds, edits or removes.
  const before = await change({ type: "sender", entry: "eve@shop.test", list: "blocked" });
  const both = await change({ type: "sender", entry: "ann@shop.test", list: "blocked" });
  const late: MailFilterChange[] = [
    { type: "sender", entry: "bob@shop.test", list: "blocked" },
    { type: "sender", entry: "eve@shop.test", list: null },
    { type: "saveRule", id: null, rule: { ...RULE, from: ["eve@shop.test"], markRead: true } },
  ];
  for (const next of late) await assert.rejects(change(next, before), /refused/);
  assert.deepEqual(await load(), both);
  for (const entry of ["eve@shop.test", "ann@shop.test"]) await change({ type: "sender", entry, list: null });
  // Removing an entry that is gone by the time the server looks it up is done, not refused.
  const removed = { ...(await load()), blocked: before.blocked };
  assert.deepEqual((await change({ type: "sender", entry: "eve@shop.test", list: null }, removed)).blocked, []);

  // One condition holds 64 values, where a domain takes two.
  const many = (count: number, domain: string) => Array.from({ length: count }, (_, index) => `${domain.startsWith("@") ? "a" : "@a"}${index}${domain}`);
  const largest = await addRule({ from: many(32, ".shop.test"), to: many(64, "@solace.test"), markRead: true });
  await assert.rejects(addRule({ from: many(33, ".shop.test"), markRead: true }), /refused/);
  await change({ type: "deleteRule", id: largest, opened: (await load()).rules[0]?.rule ?? undefined });

  // Rules: order, overlap, a disabled rule, spam, mailing lists and a deleted folder.
  const receiptsRule = await addRule({ to: [PLUS], moveTo: receipts, markRead: true });
  const shopRule = await addRule({ from: ["@shop.test"], moveTo: shop });
  const orders: Delivery[] = [
    { from: "orders@shop.test", to: PLUS, subject: "both rules" },
    { from: "letter@news.shop.test", subject: "second rule" },
    { from: "person@other.test", subject: "no rule" },
    { from: "orders@shop.test", to: PLUS, subject: SPAM },
    { from: "orders@shop.test", to: PLUS, subject: `${SPAM} NOW`, headers: ["Keywords: $notjunk"] },
  ];
  const first = await deliver(...orders);
  assert.deepEqual(first.map(({ folder }) => folder), ["receipts", "shop", "inbox", "junk", "junk"], "first match wins, spam skips rules");
  assert.deepEqual(first.map(({ read }) => read), [true, false, false, false, false], "only the matching rule marks as read");
  await change({ type: "moveRule", id: shopRule, to: 0 });
  assert.deepEqual(await folders(...orders.slice(0, 3)), ["shop", "shop", "inbox"], "after reordering");
  // Spam that answers a message the owner sent skips the rules too, but the server keeps it out of Spam.
  const answered = `${randomUUID()}@solace.test`;
  const [question] = await mail(["Email/set", { accountId, create: { sent: { mailboxIds: { [sent]: true }, messageId: [answered], subject: SPAM } } }]);
  assert.ok(question.created?.sent);
  const headers = [`In-Reply-To: <${answered}>`, `References: <${answered}>`];
  assert.deepEqual(await folders({ from: "orders@shop.test", to: PLUS, subject: `RE: ${SPAM}`, headers }), ["inbox"], "spam that answers the owner");
  await change({ type: "enableRule", id: shopRule, enabled: false });
  assert.deepEqual(await folders(...orders.slice(0, 3)), ["receipts", "inbox", "inbox"], "with the first rule off");
  await change({ type: "sender", entry: "orders@shop.test", list: "allowed" });
  assert.deepEqual(await folders(orders[3]), ["receipts"], "rules still run for an allowed sender's spam-like mail");
  await change({ type: "sender", entry: "orders@shop.test", list: "blocked" });
  assert.deepEqual(await folders(orders[0]), ["junk"], "a blocked sender's mail never reaches a rule");
  await change({ type: "sender", entry: "orders@shop.test", list: null });
  await editRule(shopRule, { mailingList: { id: "dev.lists.test" }, moveTo: shop });
  await change({ type: "enableRule", id: shopRule, enabled: true });
  const anyList = await addRule({ mailingList: "any", markRead: true });
  const lists = await deliver(
    { from: "person@other.test", subject: "this list", headers: ["List-Id: Developers <dev.lists.test>"] },
    { from: "person@other.test", subject: "another list", headers: ["List-Id: <other-dev.lists.test>"] },
    { from: "person@other.test", subject: "a newsletter", headers: ["List-Unsubscribe: <https://other.test/u>"] },
    { from: "person@other.test", subject: "no list" },
  );
  assert.deepEqual(lists.map(({ folder }) => folder), ["shop", "inbox", "inbox", "inbox"], "one mailing list");
  assert.deepEqual(lists.map(({ read }) => read), [false, true, true, false], "any mailing list");
  await change({ type: "deleteRule", id: anyList, opened: { ...RULE, mailingList: "any", markRead: true } });
  await editRule(shopRule, { from: ["person@other.test"], moveTo: shop });
  await mail(["Mailbox/set", { accountId, destroy: [shop] }]);
  const replacement = await createFolder("enc1.replacement");
  assert.notEqual(replacement, shop, "a new folder never takes over a deleted folder's id");
  assert.deepEqual(await folders({ from: "person@other.test", subject: "deleted folder" }), ["inbox"]);
  const { rules, guards } = await load();
  assert.deepEqual(rules.map(({ id, rule }) => [id, rule?.moveTo]), [[shopRule, shop], [receiptsRule, receipts]]);
  assert.equal(guards.length, 2);

  // A SimpleLogin forward gets its original sender back before rules look at it.
  await editRule(shopRule, { from: ["ann@example.com"], moveTo: receipts });
  const simpleLoginMail: Delivery = {
    from: '"Ann - ann at example.com" <reverse@simplelogin.co>',
    subject: "forwarded",
    headers: ["X-SimpleLogin-Type: Forward", "X-SimpleLogin-Envelope-To: alias@simplelogin.co", "X-SimpleLogin-Original-From: Ann <ann@example.com>"],
    signed: true,
  };
  const [forward] = await deliver(simpleLoginMail);
  assert.deepEqual([forward.from, forward.folder], ["ann@example.com", "receipts"], "SimpleLogin forward");
  await change({ type: "sender", entry: "ann@example.com", list: "blocked" });
  assert.deepEqual(await folders(simpleLoginMail), ["junk"], "SimpleLogin forward from a blocked sender");
  // The forward is what passes DMARC, so an allowed address is taken at its word here, as the lists' own text says.
  await change({ type: "sender", entry: "ann@example.com", list: "allowed" });
  assert.deepEqual(await folders({ ...simpleLoginMail, subject: SPAM }), ["receipts"], "SimpleLogin forward that names an allowed sender");
  await change({ type: "sender", entry: "ann@example.com", list: null });

  // An auto-reply goes out beside a rule that files the mail, and never to a blocked sender.
  const vacation = jmapClient(base, [CORE, "urn:ietf:params:jmap:vacationresponse"], USER);
  const reply = { isEnabled: true, subject: "Away until Monday", textBody: "I read mail again on Monday." };
  await vacation(["VacationResponse/set", { accountId, update: { singleton: reply } }]);
  await change({ type: "sender", entry: "blocked@solace.test", list: "blocked" });
  const away = await deliver(
    { from: "blocked@solace.test", to: PLUS, subject: "from a blocked sender" },
    { from: "friend@solace.test", to: PLUS, subject: "from a friend" },
  );
  assert.deepEqual(away.map(({ folder }) => folder), ["junk", "receipts"], "with an auto-reply on");
  const subjects = async (user: string) => {
    const inbox = jmapClient(base, [CORE, MAIL], user);
    const id = (await getSession(base, user)).primaryAccounts[MAIL];
    const [found] = await inbox(["Email/query", { accountId: id }]);
    const [emails] = await inbox(["Email/get", { accountId: id, ids: found.ids, properties: ["subject"] }]);
    return emails.list.map(({ subject }) => subject);
  };
  await waitUntil(async () => assert.deepEqual(await subjects("friend@solace.test"), [reply.subject]));
  assert.deepEqual(await subjects("blocked@solace.test"), [], "no auto-reply to a blocked sender");
  // One reply per sender, until a list or rule changes the script the server remembers them by.
  await deliver({ from: "friend@solace.test", subject: "again" });
  await change({ type: "sender", entry: "@spam.test", list: "blocked" });
  await deliver({ from: "friend@solace.test", subject: "after a change" });
  await waitUntil(async () => assert.deepEqual(await subjects("friend@solace.test"), [reply.subject, reply.subject]));
  const [stored] = await vacation(["VacationResponse/get", { accountId, ids: ["singleton"] }]);
  assert.equal(stored.list[0].isEnabled, true, "saving a sender keeps the auto-reply");

  // Encryption at rest covers mail wherever a list or rule puts it.
  const { publicKey: armored } = await generateKey({ userIDs: [{ email: USER }], format: "armored" });
  const settings = jmapClient(base, [CORE, STALWART], USER);
  const [key] = await settings(["x:PublicKey/set", { accountId, create: { key: { description: "probe", key: armored } } }]);
  const encryptionAtRest = {
    "@type": "Enabled", publicKey: key.created?.key.id, headerProtection: "none", encryptOnAppend: false, allowSpamTraining: false,
  };
  const [atRest] = await settings(["x:AccountSettings/set", { accountId, update: { singleton: { encryptionAtRest } } }]);
  assert.ok(atRest.updated, JSON.stringify(atRest.notUpdated));
  const sealed = await deliver(
    { from: "friend@solace.test", to: PLUS, subject: "sealed receipt" },
    { from: "blocked@solace.test", subject: "sealed and blocked" },
    { from: "friend@solace.test", subject: "sealed inbox" },
  );
  assert.deepEqual(sealed.map(({ folder }) => folder), ["receipts", "junk", "inbox"]);
  assert.ok(sealed.every(({ encrypted }) => encrypted), "every message is encrypted at rest");

  // Another app's script is seen before anything is saved over it.
  const upload = await fetch(`${base}/jmap/upload/${accountId}/`, {
    method: "POST",
    headers: { Authorization: `Basic ${btoa(`${USER}:${PASSWORD}`)}`, "Content-Type": "application/sieve" },
    body: 'require ["fileinto"]; keep;',
  });
  const { blobId } = await upload.json() as { blobId: string };
  const sieve = jmapClient(base, [CORE, "urn:ietf:params:jmap:sieve"], USER);
  await sieve(["SieveScript/set", { accountId, create: { own: { name: "other-app", blobId } }, onSuccessActivateScript: "#own" }]);
  assert.equal((await load()).otherScript, true);
});
console.log("Sender lists, rules, auto-reply, SimpleLogin forwards, spam and encryption at rest work together.");
