/** Append the next mailbox page without duplicate ids. */
export function appendMailboxMessages<T extends { id: string }>(
  currentMessages: T[],
  nextMessages: T[],
): T[] {
  if (nextMessages.length === 0) {
    return [];
  }

  const existingIds = new Set(currentMessages.map((message) => message.id));
  return nextMessages.filter((message) => !existingIds.has(message.id));
}
