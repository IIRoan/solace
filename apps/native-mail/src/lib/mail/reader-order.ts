import { resolveMailAutoAdvanceTarget } from "@workspace/calendar-core";

/** The message listed above the open conversation, or null at the top or without a list order. */
export function previousReaderMessageId(
  readerOrder: readonly string[],
  messageId: string,
  threadMessages: readonly { id: string }[],
): string | null {
  // The list holds one message per conversation, which need not be the open one.
  const listedId = [messageId, ...threadMessages.map((entry) => entry.id)].find(
    (id) => readerOrder.includes(id),
  );
  return listedId
    ? resolveMailAutoAdvanceTarget(readerOrder, [], listedId, "previous")
    : null;
}
