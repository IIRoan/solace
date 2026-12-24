import {
  captureSessionDataScope,
  subscribeSessionDataScope,
  type SessionDataScope,
} from "@workspace/native-core/lib/session-data-lifecycle";
import { markUnreadReported, readOutgoingMessages, type LeftMessages, type StoredMessage } from "./outgoing-message-store";
import { markOutgoingSent, startOutgoingMessage } from "./outgoing-messages";

/** What earlier launches left of this session's account; `waiting` still has to be settled. */
type Interrupted = {
  session: SessionDataScope;
  claimed: Set<string>;
  waiting: StoredMessage[];
  unread: string[];
  /** A message was lost or stayed unreadable, which the user still has to hear once. */
  unreadable: boolean;
  complete: boolean;
  reading: Promise<boolean> | null;
  retry?: ReturnType<typeof setTimeout>;
};

const RETRY_MS = 30_000;
const NONE: StoredMessage[] = [];
const NOTHING_READ: LeftMessages = { messages: NONE, unread: null, damaged: false };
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

/** A new list each time, so a subscriber sees the change even when nothing was added. */
function changeWaiting(current: Interrupted, waiting: StoredMessage[]): void {
  current.waiting = [...waiting];
  for (const listener of listeners) listener();
}

/** One message that stays unreadable must not keep every draft closed, so after one retry the user is told instead. */
async function retry(current: Interrupted): Promise<void> {
  if ((await claimInterruptedSends()) || interrupted !== current) return;
  current.complete = true;
  current.unreadable = true;
  changeWaiting(current, current.waiting);
  await markUnreadReported(current.unread);
}

async function claim(current: Interrupted): Promise<boolean> {
  const { messages, unread, damaged } = await readOutgoingMessages().catch(() => NOTHING_READ);
  if (interrupted !== current) return false;
  const found = messages.filter(({ sendScope }) => !current.claimed.has(sendScope));
  for (const message of found) {
    const { sendScope, draft } = message;
    current.claimed.add(sendScope);
    startOutgoingMessage(sendScope, draft.draftId ? [draft.draftId] : []);
    if (onlyDraftLeft(message)) markOutgoingSent(sendScope);
  }
  current.unread = unread ?? [];
  current.complete = unread?.length === 0;
  if (current.complete) clearTimeout(current.retry);
  else current.retry ??= setTimeout(() => void retry(current).catch(() => undefined), RETRY_MS);
  if (damaged) current.unreadable = true;
  if (damaged || found.length > 0) changeWaiting(current, [...current.waiting, ...found]);
  return current.complete;
}

/** Whether no draft can belong to an interrupted send without that being known; false until one of those that cannot be read was tried again. */
export function areInterruptedSendsClaimed(): boolean {
  const session = captureSessionDataScope();
  return !session || (interrupted?.session === session && interrupted.complete);
}

/** Claims the drafts of what earlier launches were sending, so none is opened and sent again as a new message; asks again for what could not be read. */
export function claimInterruptedSends(): Promise<boolean> {
  const session = captureSessionDataScope();
  if (!session || areInterruptedSendsClaimed()) return Promise.resolve(true);
  if (interrupted?.session !== session) interrupted = { session, claimed: new Set(), waiting: NONE, unread: [], unreadable: false, complete: false, reading: null };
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

/** True once when a message could not be read, so nobody can say whether it went out. */
export function takeUnreadableNotice(): boolean {
  const unreadable = interrupted?.unreadable ?? false;
  if (interrupted) interrupted.unreadable = false;
  return unreadable;
}

export function subscribeInterruptedSends(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
