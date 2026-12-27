import type { ComposeDraft, DraftSaveStatus, MailComposeBridge } from "./mail-compose-types";

export type ComposeDraftSaver = {
  save: () => Promise<string | null>;
  flush: () => Promise<string | null>;
  settle: () => Promise<string | null>;
  cancelPending: () => void;
};

export type ComposeCloseActions = {
  dismiss: () => void;
  discardDraft?: (draftId: string) => void;
  openDraft?: (draftId: string) => void;
};

export const composeBridgeRef: { current: MailComposeBridge | null } = {
  current: null,
};

const composeDraftSaveRef: {
  current: ComposeDraftSaver | null;
} = { current: null };

const composeCloseActionsRef: { current: ComposeCloseActions | null } = {
  current: null,
};

export function getMailComposeBridge(): MailComposeBridge | null {
  return composeBridgeRef.current;
}

export function registerComposeDraftSaver(saver: ComposeDraftSaver | null) {
  composeDraftSaveRef.current = saver;
}

export async function flushComposeDraftSave(): Promise<string | null> {
  if (!composeDraftSaveRef.current) {
    return null;
  }
  return composeDraftSaveRef.current.flush();
}

/** Drops a pending autosave and waits for one in flight, whose draft it returns, so a send or discard takes what is actually stored. */
export async function settleComposeDraftSave(): Promise<string | null> {
  return (await composeDraftSaveRef.current?.settle()) ?? null;
}

export function cancelComposeDraftSave(): void {
  composeDraftSaveRef.current?.cancelPending();
}

export function registerComposeCloseActions(
  actions: ComposeCloseActions | null,
): void {
  composeCloseActionsRef.current = actions;
}

export function getComposeCloseActionsRef() {
  return composeCloseActionsRef;
}

const composeSends = new Map<string, Promise<boolean>>();

/** Remembers a send under way: true once the server took the message, false when it is still here to send. */
export async function trackComposeSend(composeSessionId: string, send: Promise<boolean>): Promise<void> {
  composeSends.set(composeSessionId, send);
  await send.finally(() => composeSends.delete(composeSessionId));
}

export function findComposeSend(composeSessionId: string): Promise<boolean> | undefined {
  return composeSends.get(composeSessionId);
}

export type { ComposeDraft, DraftSaveStatus, MailComposeBridge };
