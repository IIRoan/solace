import type { JmapEmailMessage } from "./mail-jmap-types";

/** True when a body payload is present; `bodyStructure` alone does not count because list/thread metadata includes it without bodyValues. */
export function messageHasLoadedBody(message: JmapEmailMessage): boolean {
  return Boolean(
    message.bodyValues ||
    message.textBody?.length ||
    message.htmlBody?.length ||
    message.attachments?.length,
  );
}

/** Merge list preview rows with full-body fetches without dropping loaded content. */
export function mergeMailMessage(
  existing: JmapEmailMessage,
  incoming: JmapEmailMessage,
  preserveBodyValues = false,
): JmapEmailMessage {
  if (messageHasLoadedBody(incoming)) {
    const merged = { ...existing, ...incoming };
    // Native rows can carry part ids without the text already loaded for the detail view.
    if (preserveBodyValues && !incoming.bodyValues && existing.bodyValues) {
      merged.bodyValues = existing.bodyValues;
    }
    return merged;
  }

  if (messageHasLoadedBody(existing)) {
    return {
      ...existing,
      ...incoming,
      bodyStructure: existing.bodyStructure,
      bodyValues: existing.bodyValues,
      textBody: existing.textBody,
      htmlBody: existing.htmlBody,
      attachments: existing.attachments,
    };
  }

  return { ...existing, ...incoming };
}

/** Merge a body/metadata fetch without clobbering local keyword state, so optimistic $seen/$flagged updates survive slower Email/get responses. */
export function mergeMailMessagePreservingKeywords(
  existing: JmapEmailMessage,
  incoming: JmapEmailMessage,
): JmapEmailMessage {
  return {
    ...mergeMailMessage(existing, incoming),
    keywords: existing.keywords,
  };
}

function receivedTime(message: JmapEmailMessage): number {
  return message.receivedAt ? Date.parse(message.receivedAt) : 0;
}

export function sortMessagesNewestFirst(
  messages: JmapEmailMessage[],
): JmapEmailMessage[] {
  return [...messages].sort((a, b) => receivedTime(b) - receivedTime(a));
}

export function mergeConversationMessages(
  messageSets: JmapEmailMessage[][],
  merge: (
    existing: JmapEmailMessage,
    incoming: JmapEmailMessage,
  ) => JmapEmailMessage,
): JmapEmailMessage[] {
  const byId = new Map<string, JmapEmailMessage>();
  for (const messages of messageSets) {
    for (const message of messages) {
      const existing = byId.get(message.id);
      byId.set(message.id, existing ? merge(existing, message) : message);
    }
  }
  return [...byId.values()].sort((a, b) => receivedTime(a) - receivedTime(b));
}
