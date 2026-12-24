/** Probe sending from plus addresses as ordinary accounts, and the aliases the API uses as masked addresses, on fresh, outbound-isolated Stalwart containers. */
import { parseArgs } from "node:util";

import {
  createMailSendAttempt,
  MailRecipientsRefusedError,
  sendJmapMessage,
  cancelHeldJmapSubmission,
  type JmapRequest,
  type OutgoingJmapMessage,
} from "../../../packages/calendar-core/src/mail-jmap-email-set.ts";
import { isMaskedMailAddress } from "../../../packages/calendar-core/src/mail-sender.ts";
import { getOriginalRecipient, type MailSimpleLoginFields } from "../../../packages/calendar-core/src/mail-simplelogin.ts";
import { MASKED_REPLY_KEYWORD, receivedMaskedAddress } from "../../../packages/calendar-core/src/mail-reply-identity.ts";
import { CORE, getSession, jmapClient, MAIL, PASSWORD, waitUntil, withTarget } from "./probe-subject-search.mts";

const SUBMISSION = "urn:ietf:params:jmap:submission";
const VACATION = "urn:ietf:params:jmap:vacationresponse";
const SCHEDULED_IN_MS = 4_000;
const ALEX = "alex@solace.test";
const MIRA = "mira@solace.test";
const MASKED = "k7qd.maple";
const KEPT = "b4rn.river";

type Message = MailSimpleLoginFields & {
  subject: string;
  from: { name?: string | null; email: string }[];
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
type SetResult = { updated?: Record<string, unknown>; notUpdated?: Record<string, { type: string }> };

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
  const identityEmails = async () => {
    const [{ list }] = await jmap(["Identity/get", { accountId }]);
    return list.map(({ email }) => email);
  };
  return { accountId, identityId, mailbox, request, send, messages, received, identityEmails, refused };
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

type Operator = {
  setAliases: (accountId: string, names: string[]) => Promise<SetResult>;
  deleteAccount: (accountId: string) => Promise<unknown>;
};

/** Sets aliases as `set_masked_aliases` in the API does. */
async function probeMaskedAddresses(alex: Mailbox, mira: Mailbox, { setAliases, deleteAccount }: Operator) {
  const address = `${MASKED}@solace.test`;
  const kept = `${KEPT}@solace.test`;
  await setAliases(alex.accountId, [MASKED, KEPT]);
  await mira.send("masked on", address);
  await mira.send("masked by bcc", MIRA, { bcc: [address] });
  const delivered = await alex.received("masked on");
  const blind = await alex.received("masked by bcc");
  const identities = await alex.identityEmails();
  const own = [{ email: ALEX }];
  const taken = await Promise.all(["alex", MASKED].map((name) => setAliases(mira.accountId, [name])));

  await setAliases(alex.accountId, [KEPT]);
  const offRefused = await mira.refused("masked off", address);
  await alex.request([CORE, VACATION], [
    ["VacationResponse/set", { accountId: alex.accountId, update: { singleton: { isEnabled: true, subject: "Away", textBody: "Probe." } } }, "0"],
  ]);
  await mira.send("masked still on", kept);
  await alex.received("masked still on");
  const autoReply = await mira.received("Away");
  const subjects = (await alex.messages("inbox")).map(({ subject }) => subject);

  await deleteAccount(alex.accountId);
  return {
    clientRecognisesAddress: isMaskedMailAddress(address) && isMaskedMailAddress(kept),
    toNamesMaskedAddress: delivered.to[0]?.email === address,
    clientFindsTheAddressOfABlindCopy: receivedMaskedAddress(own, blind) === address && receivedMaskedAddress(own, delivered) === address,
    // Solace leaves these out of From, so this only says whether that is still needed.
    everyAliasIsAnIdentity: [ALEX, address, kept].every((email) => identities.includes(email)),
    noOneElseCanHaveIt: taken.every(({ notUpdated }) => notUpdated?.[mira.accountId]?.type === "primaryKeyViolation"),
    offNotDelivered: offRefused && !subjects.includes("masked off"),
    autoReplyHidesTheMailbox: autoReply.from[0]?.email === kept && !autoReply.from[0].name && autoReply["header:Return-Path:asRaw"].trim() !== `<${ALEX}>`,
    accountDeletionEndsThem: await mira.refused("account deleted", kept),
  };
}

const { values } = parseArgs({
  options: {
    assert: { type: "boolean" },
    image: { type: "string", default: "localhost/solace-test-stalwart" },
  },
});
const passed = await withTarget(values.image, async ({ base }) => {
  const admin = jmapClient(base, [CORE, "urn:stalwart:jmap"], "admin");
  const [{ list: domains }] = await admin(["x:Domain/get", { ids: null }]);
  const domainId = domains.find(({ name }) => name === "solace.test")?.id ?? "";
  // Production has no catch-all; the test domain's would accept mail to a masked address that is off.
  await admin(["x:Domain/set", { update: { [domainId]: { catchAllAddress: null } } }]);
  const account = (name: string) => ({
    "@type": "User",
    name,
    description: `The real ${name}`,
    domainId,
    roles: { "@type": "User" },
    credentials: { 0: { "@type": "Password", secret: PASSWORD } },
  });
  await admin(["x:Account/set", { create: { alex: account("alex"), mira: account("mira") } }]);
  const [alex, mira] = await Promise.all([openMailbox(base, ALEX), openMailbox(base, MIRA)]);
  const plus = await probePlusAddresses(alex, mira);
  const masked = await probeMaskedAddresses(alex, mira, {
    setAliases: async (accountId, names) => {
      const aliases = Object.fromEntries(names.map((name, index) => [index, { enable: true, name, domainId, description: null }]));
      const [result] = await admin(["x:Account/set", { update: { [accountId]: { aliases } } }]);
      return result as SetResult; // The one call above.
    },
    deleteAccount: (accountId) => admin(["x:Account/set", { destroy: [accountId] }]),
  });
  console.log(JSON.stringify({ plus, masked }, null, 2));
  return [...Object.values(plus), ...Object.values(masked)].every(Boolean);
});
if (values.assert && !passed) process.exitCode = 1;
