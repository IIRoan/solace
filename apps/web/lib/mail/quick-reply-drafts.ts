import { useSyncExternalStore } from "react";

export type QuickReplyDraft = { text: string; files: File[] };

const EMPTY_DRAFT: QuickReplyDraft = { text: "", files: [] };

/** Unsent quick replies by message id, in memory only, so closing the reader never loses one. */
const drafts = new Map<string, QuickReplyDraft>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useQuickReplyDraft(messageId: string | undefined): QuickReplyDraft {
  const read = () => (messageId === undefined ? undefined : drafts.get(messageId)) ?? EMPTY_DRAFT;
  return useSyncExternalStore(subscribe, read, () => EMPTY_DRAFT);
}

export function updateQuickReplyDraft(messageId: string, change: (draft: QuickReplyDraft) => Partial<QuickReplyDraft>): void {
  const current = drafts.get(messageId) ?? EMPTY_DRAFT;
  drafts.set(messageId, { ...current, ...change(current) });
  for (const listener of listeners) listener();
}

export function hasUnsentQuickReply(): boolean {
  return [...drafts.values()].some(({ text, files }) => text.trim() !== "" || files.length > 0);
}

export function clearQuickReplyDrafts(): void {
  drafts.clear();
  for (const listener of listeners) listener();
}
