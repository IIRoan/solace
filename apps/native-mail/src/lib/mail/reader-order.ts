import { resolveMailAutoAdvanceTarget } from "@workspace/calendar-core";

/** The message listed above or below the open conversation, or null at either end or without a list order. */
export function adjacentReaderMessageId(
  readerOrder: readonly string[],
  messageId: string,
  threadMessages: readonly { id: string }[],
  direction: "previous" | "next",
): string | null {
  const listed = new Set(readerOrder);
  // The list holds one message per conversation, which need not be the open one.
  const listedId = [messageId, ...threadMessages.map((entry) => entry.id)].find((id) => listed.has(id));
  return listedId ? resolveMailAutoAdvanceTarget(readerOrder, [], listedId, direction) : null;
}
