import { resolveMailAutoAdvanceTarget } from "@workspace/calendar-core";

/** Puts a message that stayed back beside a neighbour it had; an order from another list is left alone. */
export function restoreToReaderOrder(order: string[], previous: readonly string[], messageId: string): string[] {
  const index = previous.indexOf(messageId);
  const listed = new Set(order);
  if (index < 0 || listed.has(messageId)) return order;
  const above = previous.slice(0, index).reverse().find((id) => listed.has(id));
  const below = previous.slice(index + 1).find((id) => listed.has(id));
  if (above === undefined && below === undefined) return order;
  const at = above === undefined ? order.indexOf(below ?? "") : order.indexOf(above) + 1;
  return [...order.slice(0, at), messageId, ...order.slice(at)];
}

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
