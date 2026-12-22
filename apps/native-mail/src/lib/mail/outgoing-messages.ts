import type { QueryClient } from "@tanstack/react-query";
import { subscribeSessionDataScope } from "@workspace/native-core/lib/session-data-lifecycle";
import type { ComposeRequest } from "./compose-request";
import { runUnsavedMailWork } from "./unsaved-mail-work";

/** A message that left compose: being sent, or waiting to be opened again because it failed or was undone. */
type OutgoingMessage = {
  /** Its copies in Drafts; each save replaces the last one under a new id. */
  draftIds: Set<string>;
  /** Reopens it as it was; null while it is being sent. */
  request: ComposeRequest | null;
  release: () => void;
};

const outgoing = new Map<string, OutgoingMessage>();

/** Called at the hand-off, so its copy in Drafts cannot be opened and sent a second time meanwhile. */
export function startOutgoingMessage(sendScope: string, draftIds: Iterable<string>): void {
  forgetOutgoingMessage(sendScope);
  outgoing.set(sendScope, { draftIds: new Set(draftIds), request: null, release: () => undefined });
}

export function addOutgoingDraft(sendScope: string, draftId: string): void {
  outgoing.get(sendScope)?.draftIds.add(draftId);
}

/** Keeps a message until it is opened, let go or the session ends, and counts it as unsaved work so sign-out warns about it. */
export function holdOutgoingMessage(queryClient: QueryClient, sendScope: string, request: ComposeRequest): void {
  const draftIds = new Set(outgoing.get(sendScope)?.draftIds);
  if (request.restore?.draftId) draftIds.add(request.restore.draftId);
  const settled = new Promise<void>((release) => outgoing.set(sendScope, { draftIds, request, release }));
  runUnsavedMailWork(queryClient, () => settled).catch(() => undefined);
}

export function forgetOutgoingMessage(sendScope: string): void {
  outgoing.get(sendScope)?.release();
  outgoing.delete(sendScope);
}

/** Compose shows it now, so it is no longer waiting. */
export function settleReopenedMessage(request: ComposeRequest): void {
  for (const [sendScope, message] of outgoing) {
    if (message.request === request) forgetOutgoingMessage(sendScope);
  }
}

/** What reopens a message that is waiting; undefined once it was opened, let go or signed out of. */
export function waitingOutgoingRequest(sendScope: string): ComposeRequest | undefined {
  return outgoing.get(sendScope)?.request ?? undefined;
}

/** The message a draft belongs to; its `request` is null while it is being sent. */
export function findOutgoingDraft(draftId: string): Pick<OutgoingMessage, "request"> | undefined {
  return [...outgoing.values()].find((message) => message.draftIds.has(draftId));
}

subscribeSessionDataScope(() => {
  for (const sendScope of [...outgoing.keys()]) forgetOutgoingMessage(sendScope);
});
