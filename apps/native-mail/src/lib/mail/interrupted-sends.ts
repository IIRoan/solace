import {
  captureSessionDataScope,
  subscribeSessionDataScope,
  type SessionDataScope,
} from "@workspace/native-core/lib/session-data-lifecycle";
import { readOutgoingMessages, type StoredMessage } from "./outgoing-message-store";
import { markOutgoingSent, startOutgoingMessage } from "./outgoing-messages";

/** What earlier launches left of this session's account; `waiting` still has to be settled. */
type Interrupted = {
  session: SessionDataScope;
  claimed: Set<string>;
  waiting: StoredMessage[];
  complete: boolean;
  reading: Promise<boolean> | null;
  retry?: ReturnType<typeof setTimeout>;
};

const RETRY_MS = 30_000;
const NONE: StoredMessage[] = [];
let interrupted: Interrupted | null = null;
const listeners = new Set<() => void>();

subscribeSessionDataScope(() => {
  clearTimeout(interrupted?.retry);
  interrupted = null;
});

/** Only its draft is left of a message the server already took. */
export function onlyDraftLeft({ attempt, edited }: Pick<StoredMessage, "attempt" | "edited">): boolean {
  return Boolean(attempt?.acknowledged) && !edited;
}

async function claim(current: Interrupted): Promise<boolean> {
  clearTimeout(current.retry);
  const { messages, complete } = await readOutgoingMessages().catch(() => ({ messages: NONE, complete: false }));
  if (interrupted !== current) return false;
  const found = messages.filter(({ sendScope }) => !current.claimed.has(sendScope));
  for (const message of found) {
    const { sendScope, draft } = message;
    current.claimed.add(sendScope);
    startOutgoingMessage(sendScope, draft.draftId ? [draft.draftId] : []);
    if (onlyDraftLeft(message)) markOutgoingSent(sendScope);
  }
  current.complete = complete;
  if (!complete) current.retry = setTimeout(() => void claimInterruptedSends().catch(() => undefined), RETRY_MS);
  if (found.length > 0) {
    current.waiting = [...current.waiting, ...found];
    for (const listener of listeners) listener();
  }
  return complete;
}

/** Whether no draft can belong to an interrupted send without that being known; false while one of those could not be read. */
export function areInterruptedSendsClaimed(): boolean {
  const session = captureSessionDataScope();
  return !session || (interrupted?.session === session && interrupted.complete);
}

/** Claims the drafts of what earlier launches were sending, so none is opened and sent again as a new message; asks again for what could not be read. */
export function claimInterruptedSends(): Promise<boolean> {
  const session = captureSessionDataScope();
  if (!session || areInterruptedSendsClaimed()) return Promise.resolve(true);
  if (interrupted?.session !== session) interrupted = { session, claimed: new Set(), waiting: NONE, complete: false, reading: null };
  const current = interrupted;
  current.reading ??= claim(current).finally(() => { current.reading = null; });
  return current.reading;
}

export function waitingInterruptedSends(): StoredMessage[] {
  return interrupted?.waiting ?? NONE;
}

/** Hands each message out once, so it is settled and announced once. */
export function takeInterruptedSends(): StoredMessage[] {
  const waiting = waitingInterruptedSends();
  if (interrupted) interrupted.waiting = NONE;
  return waiting;
}

export function subscribeInterruptedSends(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
