export function buildReplyContext(message: {
  threadId?: string;
  messageId?: string[];
  references?: string[];
}) {
  const messageIds = (message.messageId ?? []).filter(Boolean);
  const references = Array.from(
    new Set([...(message.references ?? []).filter(Boolean), ...messageIds]),
  );
  return {
    threadId: message.threadId ?? null,
    inReplyTo: messageIds.length > 0 ? messageIds : undefined,
    references: references.length > 0 ? references : undefined,
  };
}

export type ReplyContext = { threadId: string | null; inReplyTo?: string[]; references?: string[] };

/** A reopened draft answers the mail its own headers name, never the draft itself. */
export function readDraftReplyContext(draft: {
  threadId?: string;
  inReplyTo?: string[] | null;
  references?: string[] | null;
}): ReplyContext {
  return {
    threadId: draft.threadId ?? null,
    inReplyTo: draft.inReplyTo?.length ? draft.inReplyTo : undefined,
    references: draft.references?.length ? draft.references : undefined,
  };
}
