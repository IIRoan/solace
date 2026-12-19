import type {
  UnifiedMailSearchResult,
  UnifiedSearchEncryptionStatus,
} from "@workspace/calendar-core";
import {
  scoreMailSearchMessage,
} from "@workspace/calendar-core";
import type { JmapEmailMessage } from "@/lib/mail/types";
import { classifyMessageEncryption } from "@/lib/mail/message-security";

function getMailFromLabel(message: JmapEmailMessage): string | undefined {
  const first = message.from?.[0];
  if (!first) return undefined;
  if (first.name && first.email) return `${first.name} <${first.email}>`;
  return first.name ?? first.email ?? undefined;
}

function getMailEncryptionStatus(
  message: JmapEmailMessage,
): UnifiedSearchEncryptionStatus {
  const state = classifyMessageEncryption(message);
  if (state === "plain") return "plaintext";
  if (state === "inline_pgp" || state === "pgp_mime") {
    return "metadata-only";
  }
  return "encrypted-locked";
}

export function searchMailMessages(
  messages: JmapEmailMessage[],
  query: string,
  limit: number,
): UnifiedMailSearchResult<JmapEmailMessage>[] {
  const results = messages.flatMap((message) => {
    const scored = scoreMailSearchMessage(message, query);
    if (!scored) return [];

    const from = getMailFromLabel(message);

    return [
      {
        id: `mail:${message.id}`,
        source: "mail" as const,
        messageId: message.id,
        threadId: message.threadId,
        mailboxIds: Object.keys(message.mailboxIds ?? {}),
        title: message.subject?.trim() || "(no subject)",
        snippet: scored.snippet,
        timestamp: message.receivedAt,
        score: scored.score,
        encryptionStatus: getMailEncryptionStatus(message),
        matchedFields: scored.matchedFields,
        from,
        message,
      },
    ];
  });

  return results.sort((left, right) => right.score - left.score).slice(0, limit);
}
