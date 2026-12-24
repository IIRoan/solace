/** Probe the JMAP vacation responder and send holds on fresh, outbound-isolated Stalwart containers. */
import { parseArgs } from "node:util";

import { CORE, getSession, jmapClient, MAIL, type Session, waitUntil, withTarget } from "./probe-subject-search.mts";

const VACATION = "urn:ietf:params:jmap:vacationresponse";
const SUBMISSION = "urn:ietf:params:jmap:submission";
const SENDER = "noreply@solace.test";
const EXTERNAL = "probe@example.com";
const SUBJECT = "solace send hold probe";
const UPDATE = {
  isEnabled: true,
  fromDate: "2026-12-23T23:00:00Z",
  toDate: "2027-01-04T23:00:00Z",
  subject: "Away until January",
  textBody: "I'm away and will reply when I'm back.",
  htmlBody: null,
};

/** RFC 4865 hold times carry no fraction of a second. */
const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().replace(/\.\d+Z$/, "Z");

async function probeVacation(base: string, session: Session): Promise<boolean> {
  const jmap = jmapClient(base, [CORE, VACATION]);
  const accountId = session.primaryAccounts[VACATION] ?? session.primaryAccounts[MAIL];
  const [{ updated }] = await jmap(["VacationResponse/set", { accountId, update: { singleton: UPDATE } }]);
  const [{ list }] = await jmap(["VacationResponse/get", { accountId, ids: ["singleton"] }]);
  await jmap(["VacationResponse/set", { accountId, update: { singleton: { isEnabled: false } } }]);
  return updated?.singleton !== undefined && Object.entries(UPDATE).every(([key, value]) => list[0]?.[key] === value);
}

async function probeHolds(base: string, session: Session) {
  const jmap = jmapClient(base, [CORE, MAIL, SUBMISSION]);
  const accountId = session.primaryAccounts[MAIL];
  const capability = session.accounts[accountId].accountCapabilities[SUBMISSION] ?? {};
  const [{ list: mailboxes }, { list: identities }] = await jmap(["Mailbox/get", { accountId }], ["Identity/get", { accountId }]);
  const mailbox = (role: string) => mailboxes.find((box) => box.role === role)?.id ?? "";

  const submit = async (label: string, parameters: object, recipient = SENDER, onSuccessDestroyEmail?: string[]) => {
    const email = {
      mailboxIds: { [mailbox("drafts")]: true },
      keywords: { $draft: true },
      from: [{ email: SENDER }],
      to: [{ email: recipient }],
      subject: `${SUBJECT} ${label}`,
      textBody: [{ partId: "t", type: "text/plain" }],
      bodyValues: { t: { value: "Probe." } },
    };
    const envelope = { mailFrom: { email: SENDER, parameters }, rcptTo: [{ email: recipient }] };
    const submission = { identityId: identities[0].id, emailId: "#email", envelope };
    const [saved, submitted, implicit] = await jmap(
      ["Email/set", { accountId, create: { email } }],
      ["EmailSubmission/set", { accountId, create: { submission }, onSuccessDestroyEmail }],
    );
    return {
      id: "",
      ...submitted.created?.submission,
      refused: submitted.notCreated?.submission !== undefined,
      emailDestroyed: implicit?.destroyed?.includes(saved.created?.email?.id ?? "") ?? false,
    };
  };

  const cancel = async (id: string) => {
    const [result] = await jmap(["EmailSubmission/set", { accountId, update: { [id]: { undoStatus: "canceled" } } }]);
    return { updated: result.updated !== undefined && id in result.updated, error: result.notUpdated?.[id]?.type };
  };

  const pendingIds = async () => {
    const [{ ids }] = await jmap(["EmailSubmission/query", { accountId, filter: { undoStatus: "pending" } }]);
    return ids;
  };

  const inboxSubjects = async () => {
    const [, { list }] = await jmap(
      ["Email/query", { accountId, filter: { inMailbox: mailbox("inbox"), subject: SUBJECT } }],
      ["Email/get", { accountId, "#ids": { resultOf: "0", name: "Email/query", path: "/ids" }, properties: ["subject"] }],
    );
    return list.map(({ subject }) => subject);
  };

  const maxDelayedSend = capability.maxDelayedSend ?? 0;
  const checks: Record<string, boolean> = { futureRelease: "FUTURERELEASE" in (capability.submissionExtensions ?? {}) };
  try {
    const started = Date.now();
    const held = await submit("held", { HOLDFOR: "600" });
    const delay = Date.parse(held.sendAt ?? "") - started;
    checks.holdForPending = held.undoStatus === "pending" && Math.abs(delay - 600_000) < 30_000;
    checks.pendingQueried = (await pendingIds()).includes(held.id);
    checks.cancelUpdated = (await cancel(held.id)).updated;

    const short = await submit("canceled", { HOLDFOR: "5" });
    const shortCanceled = (await cancel(short.id)).updated;
    await submit("control", { HOLDFOR: "8" });
    const delivered = await waitUntil(async () => {
      const subjects = await inboxSubjects();
      if (!subjects.includes(`${SUBJECT} control`)) throw new Error("Control message not delivered yet");
      return subjects;
    });
    checks.canceledNeverDelivered = shortCanceled && !delivered.includes(`${SUBJECT} canceled`);
    checks.cannotUnsendAfterSend = (await cancel(short.id)).error === "cannotUnsend";

    checks.holdUntilBeyondLimitRefused = (await submit("beyond", { HOLDUNTIL: daysFromNow(8) })).refused;
    const inSixDays = daysFromNow(6);
    const scheduled = await submit("scheduled", { HOLDUNTIL: inSixDays });
    checks.holdUntilWithinLimitPending = scheduled.undoStatus === "pending";
    // An unanswered send is looked up by date, which Stalwart compares with its send time, and recognized as scheduled by its hold.
    const dueBefore = async (days: number) => (await jmap(["EmailSubmission/query", { accountId, filter: { after: daysFromNow(-2), before: daysFromNow(days) } }]))[0].ids;
    checks.scheduledFoundBySendTime = !(await dueBefore(2)).includes(scheduled.id) && (await dueBefore(9)).includes(scheduled.id);
    const [{ list: receipts }] = await jmap(["EmailSubmission/get", { accountId, ids: [scheduled.id], properties: ["undoStatus", "envelope"] }]);
    checks.holdUntilReadBack = receipts[0]?.undoStatus === "pending" && JSON.stringify(receipts[0].envelope).includes(`"HOLDUNTIL":"${inSixDays}"`);
    await cancel(scheduled.id);

    const external = await submit("external", { HOLDFOR: "600" }, EXTERNAL, ["#submission"]);
    checks.externalDestroyedWhilePending = external.emailDestroyed && (await pendingIds()).includes(external.id);
    checks.externalCancelUpdated = (await cancel(external.id)).updated;
  } finally {
    for (const id of await pendingIds()) await cancel(id);
    const [{ ids }] = await jmap(["Email/query", { accountId, filter: { subject: SUBJECT } }]);
    if (ids.length > 0) await jmap(["Email/set", { accountId, destroy: ids }]);
  }
  return { maxDelayedSend, ...checks, passed: maxDelayedSend > 0 && Object.values(checks).every(Boolean) };
}

async function probeSendFeatures(base: string) {
  const session = await getSession(base);
  const vacationAdvertised = VACATION in session.capabilities;
  const vacationRoundTrip = vacationAdvertised && (await probeVacation(base, session));
  const holds = await probeHolds(base, session);
  return { vacationAdvertised, vacationRoundTrip, holds, passed: vacationRoundTrip && holds.passed };
}

const { values } = parseArgs({
  options: {
    assert: { type: "boolean" },
    image: { type: "string", default: "localhost/solace-test-stalwart" },
  },
});
const report = await withTarget(values.image, async ({ base }) => {
  const outcome = await probeSendFeatures(base);
  console.log(JSON.stringify(outcome, null, 2));
  return outcome;
});
if (values.assert && !report.passed) process.exitCode = 1;
