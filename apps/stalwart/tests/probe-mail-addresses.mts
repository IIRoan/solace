/** Probe sending from plus addresses and the life of masked addresses, as ordinary accounts on fresh, outbound-isolated Stalwart containers. */
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import {
  createMailSendAttempt,
  MailRecipientsRefusedError,
  sendJmapMessage,
  cancelHeldJmapSubmission,
  type JmapRequest,
  type OutgoingJmapMessage,
} from "../../../packages/calendar-core/src/mail-jmap-email-set.ts";
import {
  buildMaskedAddressCreateCalls,
  buildMaskedAddressDestroyCall,
  buildMaskedAddressGetCall,
  buildMaskedAddressUpdateCall,
  MASKED_ADDRESS_USING,
} from "../../../packages/calendar-core/src/mail-masked-addresses.ts";
import { isMaskedMailAddress } from "../../../packages/calendar-core/src/mail-sender.ts";
import { getOriginalRecipient, type MailSimpleLoginFields } from "../../../packages/calendar-core/src/mail-simplelogin.ts";
import { MASKED_REPLY_KEYWORD } from "../../../packages/calendar-core/src/mail-reply-identity.ts";
import type { JmapMethodCallLike } from "../../../packages/calendar-core/src/mail-server-policy.ts";
import { CORE, getSession, jmapClient, MAIL, PASSWORD, waitUntil, withTarget } from "./probe-subject-search.mts";

const SUBMISSION = "urn:ietf:params:jmap:submission";
const VACATION = "urn:ietf:params:jmap:vacationresponse";
const LIMIT = 100;
const EXPIRES_IN_MS = 12_000;
const SCHEDULED_IN_MS = 4_000;
const ALEX = "alex@solace.test";
const MIRA = "mira@solace.test";

type Masked = { id: string; email: string; enable: boolean; expiresAt: string | null };
type Message = MailSimpleLoginFields & {
  subject: string;
  from: { email: string }[];
  to: { email: string }[];
  keywords: Record<string, boolean>;
  "header:Return-Path:asRaw": string;
};
const MESSAGE_PROPERTIES = [
  "subject",
  "from",
  "to",
  "keywords",
  "header:Return-Path:asRaw",
  "header:Delivered-To:asAddresses:all",
  "header:X-Original-To:asAddresses:all",
];
type SetResult = {
  created?: Record<string, { id: string }>;
  updated?: Record<string, unknown>;
  destroyed?: string[];
  notCreated?: Record<string, { type: string }>;
};

async function openMailbox(base: string, user: string) {
  const session = await getSession(base, user);
  const accountId = session.primaryAccounts[MAIL];
  const request: JmapRequest = async (using, methodCalls) => {
    const response = await fetch(`${base}/jmap/`, {
      method: "POST",
      headers: { Authorization: `Basic ${btoa(`${user}:${PASSWORD}`)}`, "Content-Type": "application/json" },
      body: JSON.stringify({ using, methodCalls }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  };
  const jmap = jmapClient(base, [CORE, MAIL, SUBMISSION], user);
  const [{ list: mailboxes }, { list: identities }] = await jmap(["Mailbox/get", { accountId }], ["Identity/get", { accountId }]);
  const mailbox = (role: string) => mailboxes.find((box) => box.role === role)?.id ?? "";
  const identityId = identities[0]?.id ?? "";

  const send = (subject: string, to: string, from: Partial<OutgoingJmapMessage> = {}) =>
    sendJmapMessage(
      {
        draftsMailboxId: mailbox("drafts"),
        sentMailboxId: mailbox("sent"),
        fromEmail: user,
        identityId,
        to: [to],
        subject,
        textBody: "Probe.",
        sentCopyCiphertext: null,
        ...from,
      },
      {
        mailAccountId: accountId,
        submissionAccountId: accountId,
        policy: null,
        request,
        attempt: createMailSendAttempt(user),
        onCleanupError: (error) => {
          throw error;
        },
      },
    );
  const messages = async (role: string) => {
    const [, { list }] = await jmap(
      ["Email/query", { accountId, filter: { inMailbox: mailbox(role) } }],
      ["Email/get", { accountId, "#ids": { resultOf: "0", name: "Email/query", path: "/ids" }, properties: MESSAGE_PROPERTIES }],
    );
    // Exactly the properties asked for above.
    return list as unknown as Message[];
  };
  const received = (subject: string) =>
    waitUntil(async () => {
      const message = (await messages("inbox")).find((entry) => entry.subject === subject);
      if (!message) throw new Error(`${subject} has not arrived`);
      return message;
    });
  /** The server's own word that a message to `to` was turned away. */
  const refused = async (subject: string, to: string) => {
    const outcome = await send(subject, to).catch((error: unknown) => error);
    if (!(outcome instanceof MailRecipientsRefusedError)) return false;
    const [, { list }] = await jmap(
      ["EmailSubmission/query", { accountId }],
      ["EmailSubmission/get", { accountId, "#ids": { resultOf: "0", name: "EmailSubmission/query", path: "/ids" }, properties: ["deliveryStatus"] }],
    );
    return list.some(({ deliveryStatus }) => {
      const status = (deliveryStatus as Record<string, { delivered: string; smtpReply: string }>)[to];
      return status?.delivered === "no" && status.smtpReply.startsWith("550 5.1.1");
    });
  };
  const masked = async <T,>(...calls: JmapMethodCallLike[]) => {
    const { methodResponses } = await request(MASKED_ADDRESS_USING, calls);
    return methodResponses?.[0]?.[1] as T;
  };
  const maskedList = async () => (await masked<{ list: Masked[] }>(buildMaskedAddressGetCall(accountId))).list;
  const identityEmails = async () => {
    const [{ list }] = await jmap(["Identity/get", { accountId }]);
    return list.map(({ email }) => email);
  };
  return { accountId, identityId, mailbox, request, send, messages, received, masked, maskedList, identityEmails, refused };
}

type Mailbox = Awaited<ReturnType<typeof openMailbox>>;

async function probePlusAddresses(alex: Mailbox, mira: Mailbox) {
  const plus = { fromEmail: "alex+orders@solace.test", fromName: "Alex", identityId: `${alex.identityId}+orders` };
  await alex.send("plus", MIRA, plus);
  const delivered = await mira.received("plus");

  const held = await alex.send("plus held", MIRA, { ...plus, answersMasked: true, hold: { forSeconds: 600 }, submissionToken: "a".repeat(32) });
  const canceled = await cancelHeldJmapSubmission({
    mailAccountId: alex.accountId,
    submissionAccountId: alex.accountId,
    request: alex.request,
    submissionId: held.submissionId,
    copyEmailId: held.emailId,
    draftsMailboxId: alex.mailbox("drafts"),
    onMoveError: () => undefined,
  });
  const undone = (await alex.messages("drafts")).find((entry) => entry.subject === "plus held");
  const releaseAt = Math.ceil((Date.now() + SCHEDULED_IN_MS) / 1000) * 1000;
  await alex.send("plus scheduled", MIRA, { ...plus, hold: { until: new Date(releaseAt).toISOString().replace(".000", "") }, submissionToken: "b".repeat(32) });
  const waiting = (await alex.messages("sent")).find((entry) => entry.subject === "plus scheduled");
  const early = (await mira.messages("inbox")).some((entry) => entry.subject === "plus scheduled") && Date.now() < releaseAt;
  const scheduled = await mira.received("plus scheduled");

  const refusal = (from: string) =>
    alex.send("unowned", MIRA, { fromEmail: from, identityId: `${alex.identityId}+x` }).then(
      () => "sent",
      (error: Error) => error.message,
    );
  await mira.send("reply to plus", "Alex+Orders@solace.test");
  await mira.send("plus by bcc", MIRA, { bcc: [plus.fromEmail] });
  return {
    fromAndReturnPathMatch: delivered.from[0]?.email === plus.fromEmail && delivered["header:Return-Path:asRaw"].trim() === `<${plus.fromEmail}>`,
    heldCanBeUndone: canceled === "canceled" && undone?.from[0]?.email === plus.fromEmail,
    undoneKeepsTheMaskedWarning: undone?.keywords[MASKED_REPLY_KEYWORD] === true && undone.keywords.$draft === true,
    scheduledKeepsSender:
      !early &&
      scheduled.from[0]?.email === plus.fromEmail &&
      Object.keys(waiting?.keywords ?? {}).some((keyword) => keyword.startsWith("$solace-scheduled-")),
    unownedRefused: (await Promise.all(["mira+x@solace.test", "nobody@solace.test"].map(refusal))).every((message) => message.includes("won't send from")),
    refusedLeavesNothing: (await alex.messages("drafts")).every((entry) => entry.subject !== "unowned"),
    noIdentityLeftBehind: (await alex.identityEmails()).join() === ALEX,
    serverNotesPlusAddress: getOriginalRecipient(await alex.received("plus by bcc")) === plus.fromEmail,
    serverNotesNothingForTheMailbox: getOriginalRecipient(delivered) === null,
    replyArrives: (await alex.received("reply to plus")).to[0]?.email.toLowerCase() === plus.fromEmail,
  };
}

async function probeMaskedAddresses(alex: Mailbox, mira: Mailbox, deleteAlex: () => Promise<unknown>) {
  const create = (expiresInMs?: number) => {
    const calls = buildMaskedAddressCreateCalls(alex.accountId, {
      sealedDetails: "enc1.sealed",
      expiry: expiresInMs ? "day" : "never",
      now: Date.now() - (expiresInMs ? 86_400_000 - expiresInMs : 0),
    });
    return alex.masked<SetResult>(...calls);
  };
  const plain = (await create()).created?.new?.id ?? "";
  const expiring = (await create(EXPIRES_IN_MS)).created?.new?.id ?? "";
  const expiresBy = Date.now() + EXPIRES_IN_MS + 1_500;
  const list = await alex.maskedList();
  const address = list.find(({ id }) => id === plain)?.email ?? "";
  const expiringAddress = list.find(({ id }) => id === expiring)?.email ?? "";
  const enable = (enabled: boolean) => alex.masked<SetResult>(buildMaskedAddressUpdateCall(alex.accountId, plain, { enabled }));

  await mira.send("masked on", address);
  await mira.send("masked by bcc", MIRA, { bcc: [address] });
  await mira.send("expiring on", expiringAddress);
  const delivered = await alex.received("masked on");
  const blind = await alex.received("masked by bcc");
  await alex.received("expiring on");
  await enable(false);
  const disabledRefused = await mira.refused("masked off", address);
  const others = await mira.masked<{ list?: Masked[]; type?: string }>(buildMaskedAddressGetCall(alex.accountId));
  const taken = await mira.masked<SetResult>(buildMaskedAddressDestroyCall(mira.accountId, plain));
  const asSender = await alex
    .send("from masked", MIRA, { fromEmail: address, identityId: `${alex.identityId}+x` })
    .then(() => "sent", (error: Error) => error.message);

  await sleep(Math.max(0, expiresBy - Date.now()));
  const expiredRefused = await mira.refused("expiring off", expiringAddress);
  await enable(true);
  await alex.request([CORE, VACATION], [
    ["VacationResponse/set", { accountId: alex.accountId, update: { singleton: { isEnabled: true, subject: "Away", textBody: "Probe." } } }, "0"],
  ]);
  await mira.send("masked on again", address);
  await alex.received("masked on again");
  const autoReply = await mira.received("Away");

  const room = LIMIT - (await alex.maskedList()).length;
  const fill = await alex.masked<SetResult>([
    "x:MaskedEmail/set",
    { accountId: alex.accountId, create: Object.fromEntries(Array.from({ length: room }, (_, index) => [`f${index}`, {}])) },
    "c1",
  ]);
  const over = await create();
  const removed = await alex.masked<SetResult>(buildMaskedAddressDestroyCall(alex.accountId, plain));
  const deletedRefused = await mira.refused("masked deleted", address);
  const last = (await alex.maskedList()).find(({ enable: on, expiresAt }) => on && !expiresAt)?.email ?? "";
  await mira.send("before account deletion", last);
  await alex.received("before account deletion");
  const subjects = (await alex.messages("inbox")).map(({ subject }) => subject);

  await deleteAlex();
  const accountDeletionEndsThem = await mira.refused("account deleted", last);
  return {
    clientRecognisesAddress: isMaskedMailAddress(address) && isMaskedMailAddress(expiringAddress),
    toNamesMaskedAddress: delivered.to[0]?.email === address,
    serverNotesMaskedAddress: getOriginalRecipient(blind) === address && getOriginalRecipient(delivered) === address,
    disabledNotDelivered: disabledRefused && !subjects.includes("masked off"),
    expiredNotDelivered: expiredRefused && !subjects.includes("expiring off"),
    deletedNotDelivered: deletedRefused && !subjects.includes("masked deleted"),
    privateToTheAccount: others.list === undefined && !taken.destroyed?.length,
    autoReplyHidesTheMailbox: autoReply.from[0]?.email === address && autoReply["header:Return-Path:asRaw"].trim() !== `<${ALEX}>`,
    cannotSend: asSender.includes("won't send from"),
    limitEnforced: Object.keys(fill.created ?? {}).length === room && over.notCreated?.new?.type === "overQuota",
    deletable: removed.destroyed?.includes(plain) ?? false,
    accountDeletionEndsThem,
  };
}

const { values } = parseArgs({
  options: {
    assert: { type: "boolean" },
    image: { type: "string", default: "localhost/solace-test-stalwart" },
  },
});
const passed = await withTarget(values.image, async ({ base }) => {
  const admin = jmapClient(base, [CORE, ...MASKED_ADDRESS_USING], "admin");
  const [{ list: domains }] = await admin(["x:Domain/get", { ids: null }]);
  const domainId = domains.find(({ name }) => name === "solace.test")?.id ?? "";
  // Production has no catch-all; the test domain's would accept mail to a masked address that expired.
  await admin(["x:Domain/set", { update: { [domainId]: { catchAllAddress: null } } }]);
  const account = (name: string) => ({
    "@type": "User",
    name,
    domainId,
    roles: { "@type": "User" },
    credentials: { 0: { "@type": "Password", secret: PASSWORD } },
  });
  await admin(["x:Account/set", { create: { alex: account("alex"), mira: account("mira") } }]);
  const [alex, mira] = await Promise.all([openMailbox(base, ALEX), openMailbox(base, MIRA)]);
  const plus = await probePlusAddresses(alex, mira);
  const masked = await probeMaskedAddresses(alex, mira, () => admin(["x:Account/set", { destroy: [alex.accountId] }]));
  console.log(JSON.stringify({ plus, masked }, null, 2));
  return [...Object.values(plus), ...Object.values(masked)].every(Boolean);
});
if (values.assert && !passed) process.exitCode = 1;
