import {
  continueMailSendInBackground, discardMailSendAttempt, getPrimaryMailAccountId,
  isMailSendScopeOpen, MailRecipientsRefusedError, readMailSendRecord, refusedRecipientsNotice,
  type SentJmapMessage,
} from "@workspace/calendar-core";
import { toast } from "@workspace/ui/lib/toast";
import { getMailComposeBridge, type ComposeDraft } from "@/components/mail/mail-compose-bridge";
import { getActiveE2eeSession, subscribeActiveE2eeSession, type ActiveE2eeSession } from "@/lib/e2ee-session";
import { registerUnsavedWorkCheck } from "@/hooks/use-unsaved-work";
import type { ActiveMailboxState } from "./mail-app-helpers";
import { claimOutgoing, outgoingIds, readOutgoing, removeOutgoing, saveOutgoing, type OutgoingCopy } from "./web-outgoing-store";

const active = new Map<string, Outgoing>();
const unreadable = "An interrupted message couldn't be opened. Check Sent before sending it again.";
const unknown = "Couldn't confirm your message was sent. Open it and press Send to check again.";

function currentDraft() {
  return getMailComposeBridge()?.getDraftIdRef() ?? null;
}

class Outgoing {
  phase: "sending" | "waiting" | "editing" = "sending";
  private pending = Promise.resolve();
  private unsubscribe: () => void;
  readonly scope: string;
  constructor(readonly session: ActiveE2eeSession, readonly id: string, public copy: OutgoingCopy, private unlock: () => void) {
    this.scope = `compose:${id}`;
    active.set(id, this);
    const unregister = registerUnsavedWorkCheck(this.current);
    const unsubscribe = subscribeActiveE2eeSession(() => {
      if (!this.current()) this.release();
    });
    this.unsubscribe = () => { unregister(); unsubscribe(); };
  }

  current = () => this.session === getActiveE2eeSession() && active.get(this.id) === this;

  release() {
    if (active.get(this.id) !== this) return;
    this.unsubscribe();
    active.delete(this.id);
    toast.dismiss(this.scope);
    this.unlock();
  }

  write(copy: OutgoingCopy) {
    this.copy = copy;
    const write = this.pending.then(() => {
      if (this.current() && this.copy === copy) return saveOutgoing(this.session, this.id, copy);
    });
    this.pending = write.catch(() => undefined);
    return write;
  }

  onSubmitting = async () => {
    const attempt = readMailSendRecord(this.scope);
    if (!attempt || !this.current()) throw new Error("Cannot record this send. Please try again.");
    await this.write({ ...this.copy, attempt, edited: false });
    if (!this.current()) throw new Error("Mail session changed.");
  };

  finish() {
    if (!this.current()) return;
    discardMailSendAttempt(this.scope);
    this.pending.then(() => this.current() ? removeOutgoing(this.id) : undefined).catch(() => {
      if (this.current()) toast.error("Couldn't remove an outgoing copy from this browser.");
    }).finally(() => this.release());
  }

  offer(reason: string) {
    if (!this.current()) return;
    this.phase = "waiting";
    toast.error(reason, {
      id: this.scope, duration: Infinity, closeButton: false, dismissible: false,
      action: { label: "Open", onClick: () => this.open() },
    });
  }

  open() {
    if (!this.current() || this.phase !== "waiting") return;
    const bridge = getMailComposeBridge();
    if (!bridge) {
      this.offer("Return to Mail to open your message.");
      return;
    }
    this.phase = "editing";
    toast.dismiss(this.scope);
    const { draft, sendAt } = this.copy;
    bridge.restoreDraft(draft, draft.draftId, { id: this.id, sendAt });
  }

  fail(reason: string) {
    if (!this.current()) return;
    const attempt = readMailSendRecord(this.scope);
    this.write({ ...this.copy, attempt }).catch(() => {
      if (this.current()) toast.error("Keep Mail open. This browser couldn't update your outgoing message.");
    });
    this.offer(attempt ? unknown : reason);
  }
}

export function returnOutgoingEditors() {
  for (const outgoing of active.values()) {
    if (outgoing.phase === "editing") outgoing.offer("Your unsent message is still available.");
  }
}

export function hasOutgoingWork() {
  return active.size > 0;
}

export function openOutgoingDraft(draftId: string) {
  for (const outgoing of active.values()) {
    if (outgoing.copy.draft.draftId !== draftId) continue;
    if (outgoing.phase === "waiting") outgoing.open();
    else toast(outgoing.phase === "sending" ? "This message is being sent." : "This message is already open.");
    return true;
  }
  return false;
}

export function closeOutgoing(id: string) {
  const outgoing = active.get(id);
  if (outgoing?.phase === "editing") outgoing.finish();
}

export function updateOutgoing(id: string, draft: ComposeDraft, sendAt: string | null) {
  const outgoing = active.get(id);
  if (outgoing?.phase !== "editing") return;
  const previous = outgoing.copy.draft;
  const changed = (["to", "cc", "bcc", "subject", "htmlBody", "body", "identityId", "plainTextMode"] as const)
    .some((key) => previous[key] !== draft[key]) || outgoing.copy.sendAt !== sendAt ||
    previous.attachments.length !== draft.attachments.length || previous.attachments.some((file, i) => file !== draft.attachments[i]);
  if (!changed && previous.draftId === draft.draftId) return;
  outgoing.write({ ...outgoing.copy, draft, sendAt, edited: changed || outgoing.copy.edited }).catch(() => {
    if (outgoing.current()) toast.error("Keep Mail open. This browser couldn't save your last changes.", { id: "outgoing-storage" });
  });
}

/** Leave the editor in charge if this browser cannot keep a sealed copy. */
export async function beginOutgoing(id: string, draft: ComposeDraft, sendAt: string | null) {
  const session = getActiveE2eeSession();
  if (!session || !navigator.locks || typeof indexedDB === "undefined") return null;
  const scope = `compose:${id}`;
  const previous = active.get(id);
  const copy = { draft, sendAt, attempt: readMailSendRecord(scope), edited: previous?.copy.edited ?? false };
  let outgoing = previous;
  if (!outgoing) {
    const unlock = await claimOutgoing(id);
    if (!unlock) throw new Error("Another tab is sending this message.");
    if (getActiveE2eeSession() !== session) {
      unlock();
      throw new Error("Mail session changed.");
    }
    outgoing = new Outgoing(session, id, copy, unlock);
  }
  outgoing.phase = "sending";
  const saved = await outgoing.write(copy).then(() => true, () => false);
  if (!saved || !outgoing.current() || !isMailSendScopeOpen(scope)) {
    if (previous) previous.phase = "editing";
    else {
      if (saved) outgoing.finish();
      else outgoing.release();
    }
    if (previous || saved) throw new Error("Couldn't keep this message. Review it before sending again.");
    toast.error("Keep Mail open until the send finishes. This browser couldn't save a recovery copy.");
    return null;
  }
  continueMailSendInBackground(scope);
  return outgoing;
}

async function restoreOne(id: string, session: ActiveE2eeSession, mailbox: ActiveMailboxState, accepted: (draft: ComposeDraft, receipt: SentJmapMessage) => void) {
  if (active.has(id)) return;
  const unlock = await claimOutgoing(id);
  if (!unlock) return;
  const copy = await readOutgoing(session, id).catch((error: unknown) => {
    unlock();
    throw error;
  });
  if (!copy || session !== getActiveE2eeSession()) return unlock();
  const outgoing = new Outgoing(session, id, copy, unlock);
  continueMailSendInBackground(outgoing.scope);
  const { attempt, draft, edited } = copy;
  if (!attempt) return outgoing.offer("This message was interrupted before it was sent.");
  if (attempt.accountId !== getPrimaryMailAccountId(mailbox.session)) return outgoing.release();
  const answer = await mailbox.client.confirmSend(mailbox.session, attempt, {
    sendScope: outgoing.scope, isCurrent: () => getActiveE2eeSession() === session, isUiCurrent: () => false,
    getCurrentDraftId: currentDraft, previousDraftId: draft.draftId ?? undefined, edited,
  }).catch((error: unknown) => error instanceof MailRecipientsRefusedError ? error : null);
  if (!outgoing.current()) return;
  if (!answer) return outgoing.offer(unknown);
  if (answer instanceof MailRecipientsRefusedError) return outgoing.fail(answer.message);
  if (answer.refusedRecipients) toast.error(refusedRecipientsNotice(answer.refusedRecipients), { duration: Infinity });
  if (edited) return outgoing.fail("An earlier version was sent. Your changes are still here.");
  outgoing.finish();
  accepted(draft, answer);
}

/** A restart can confirm a submission or return it to the writer, never initiate a new send. */
export async function recoverOutgoing(mailbox: ActiveMailboxState, accepted: (draft: ComposeDraft, receipt: SentJmapMessage) => void) {
  const session = getActiveE2eeSession();
  if (!session || !navigator.locks || typeof indexedDB === "undefined") return;
  const ids = await outgoingIds();
  for (const id of ids) {
    if (getActiveE2eeSession() !== session) return;
    await restoreOne(id, session, mailbox, accepted).catch(() => toast.error(unreadable));
  }
}
