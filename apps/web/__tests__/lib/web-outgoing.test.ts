import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { toast } from "@workspace/ui/lib/toast";
import { composeBridgeRef, type MailComposeBridge } from "@/components/mail/mail-compose-bridge";
import type { ActiveMailboxState } from "@/lib/mail/mail-app-helpers";
import { beginOutgoing, recoverOutgoing } from "@/lib/mail/web-outgoing";
import { claimOutgoing } from "@/lib/mail/web-outgoing-store";
import { getMailSendAttemptStore, isMailSendScopeOpen } from "@workspace/calendar-core";
import { createMailSendSessionId } from "@workspace/calendar-core";
import { generateAccountKey } from "@/lib/e2ee-crypto";
import { setActiveE2eeSession, clearActiveE2eeSession } from "@/lib/e2ee-session";
import { readOutgoing, saveOutgoing, outgoingIds } from "@/lib/mail/web-outgoing-store";

const mockRows = new Map<string, { id: string; sealed: string }>();
jest.mock("@/lib/idb-store", () => ({
  createIdbStore: () => ({
    withStore: async (_mode: string, run: (store: object) => unknown) => run({
      put: (row: { id: string; sealed: string }) => { mockRows.set(row.id, row); return row.id; },
      get: (id: string) => mockRows.get(id),
      getAllKeys: () => [...mockRows.keys()],
      delete: (id: string) => mockRows.delete(id),
    }),
  }),
}));

async function unlock() {
  const accountKey = await generateAccountKey();
  const session = { accountKey, blindIndexKey: accountKey, userId: "owner", deviceId: "browser", activatedAt: new Date() };
  setActiveE2eeSession(session);
  return session;
}

const draft = {
  to: "other@solace.test", cc: "", bcc: "", subject: "Travel plans", body: "Weekend trip", htmlBody: "", plainTextMode: true,
  attachments: [new File(["Train times"], "private.txt", { type: "text/plain" })],
  identityId: "sender", draftId: "draft", composeMode: "new" as const, replyContext: null,
};
beforeEach(() => { mockRows.clear(); });
afterEach(() => clearActiveE2eeSession());

it("opens only the sealed copy for that account and send, with the files and schedule intact", async () => {
  const session = await unlock();
  const id = createMailSendSessionId();
  const sendAt = "2028-01-02T09:00:00Z";
  await saveOutgoing(session, id, { draft, sendAt, attempt: null, edited: false });
  expect(await outgoingIds()).toEqual([id]);
  const stored = JSON.stringify([...mockRows.values()]);
  for (const field of [draft.to, draft.subject, draft.body, "private.txt", "Train times", sendAt]) expect(stored).not.toContain(field);
  const reopened = await readOutgoing(session, id);
  expect(reopened).toMatchObject({ sendAt, draft: { subject: draft.subject, draftId: "draft" } });
  expect(await reopened?.draft.attachments[0]?.text()).toBe("Train times");
  const other = createMailSendSessionId();
  const row = mockRows.get(id);
  if (!row) throw new Error("Missing row");
  mockRows.set(other, { ...row, id: other });
  await expect(readOutgoing(session, other)).rejects.toThrow();
  await expect(readOutgoing(await unlock(), id)).rejects.toThrow();
});

it("cannot finish a pending write after sign-out", async () => {
  const session = await unlock();
  const writing = saveOutgoing(session, createMailSendSessionId(), { draft, sendAt: null, attempt: null, edited: false });
  clearActiveE2eeSession();
  await expect(writing).rejects.toThrow();
  expect(mockRows.size).toBe(0);
});

jest.mock("@workspace/ui/lib/toast", () => ({
  toast: Object.assign(jest.fn(), { dismiss: jest.fn(), error: jest.fn() }),
}));

const held = new Set<string>();
beforeEach(() => {
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: {} });
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    request: async (name: string, _options: unknown, run: (lock: object | null) => Promise<void>) => {
      if (held.has(name)) return run(null);
      held.add(name);
      try { await run({}); } finally { held.delete(name); }
    },
  } });
});

it.each([true, false])("checks an interrupted submission after restart without repeating it (accepted %s)", async (accepted) => {
  const session = await unlock();
  const id = createMailSendSessionId();
  const outgoing = await beginOutgoing(id, draft, null);
  if (!outgoing) throw new Error("Missing outgoing send");
  expect(await claimOutgoing(id)).toBeNull();
  const attempt = getMailSendAttemptStore("account").get(outgoing.scope, "me@example.com");
  Object.assign(attempt, { accountId: "account", requestedAt: Date.now(), mayHaveSubmitted: true, fingerprint: "a".repeat(64) });
  await outgoing.onSubmitting();
  clearActiveE2eeSession();
  await Promise.resolve();
  setActiveE2eeSession(session);
  const receipt = { emailId: "sent", threadId: null, submissionId: "submitted" };
  const confirmSend = jest.fn(async (..._args: unknown[]) => accepted ? receipt : null);
  const mailbox = {
    session: { primaryAccounts: {}, accounts: { account: {} } },
    client: { confirmSend },
  } as unknown as ActiveMailboxState;
  const announce = jest.fn();
  await recoverOutgoing(mailbox, announce);
  expect(confirmSend).toHaveBeenCalledWith(mailbox.session, expect.objectContaining({ submissionToken: attempt.submissionToken }), expect.objectContaining({ sendScope: outgoing.scope }));
  if (accepted) {
    expect(announce).toHaveBeenCalledWith(expect.objectContaining({ subject: draft.subject }), receipt);
    expect(mockRows.size).toBe(0);
  } else {
    expect(announce).not.toHaveBeenCalled();
    const restoreDraft = jest.fn();
    composeBridgeRef.current = { restoreDraft } as unknown as MailComposeBridge;
    try {
      const action = jest.mocked(toast.error).mock.calls.at(-1)?.[1]?.action;
      if (!action || typeof action !== "object" || !("onClick" in action)) throw new Error("Missing Open");
      Reflect.apply(action.onClick, action, []);
      expect(restoreDraft).toHaveBeenCalledWith(expect.objectContaining({ attachments: [expect.objectContaining({ name: "private.txt" })] }), "draft", { id, sendAt: null });
    } finally {
      composeBridgeRef.current = null;
    }
  }
});

it("leaves a foreground send usable when the browser cannot save it", async () => {
  await unlock();
  const id = createMailSendSessionId();
  const unavailable = new File([], "missing");
  jest.spyOn(unavailable, "arrayBuffer").mockRejectedValue(new Error("Unavailable"));
  expect(await beginOutgoing(id, { ...draft, attachments: [unavailable] }, null)).toBeNull();
  expect(isMailSendScopeOpen(`compose:${id}`)).toBe(true);
});
