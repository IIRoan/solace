import { mergeConversationMessages, mergeMailMessage } from "@workspace/calendar-core";
import type { MailConversation as Thread } from "@workspace/calendar-core";
import type { JmapEmailMessage } from "./types";

export type MailConversation = Thread<JmapEmailMessage>;
export {
  buildMailboxThreadRows,
  filterRelatedThreadMessages,
  getConversationForMessage,
} from "@workspace/calendar-core";

export function mergeConversationSourceMessages(...messageSets: JmapEmailMessage[][]) {
  return mergeConversationMessages(messageSets, (existing, incoming) =>
    mergeMailMessage(existing, incoming, true),
  );
}

export function sameItems<T>(left: readonly T[], right: readonly T[]): boolean {
  return (
    left === right ||
    (left.length === right.length &&
      left.every((item, index) => item === right[index]))
  );
}

/** Rows are rebuilt on every page append; this tells whether a row actually changed. */
export function sameMailConversation(
  left: MailConversation,
  right: MailConversation,
): boolean {
  return (
    left === right ||
    (left.id === right.id &&
      left.latestMessage === right.latestMessage &&
      sameItems(left.messages, right.messages))
  );
}
