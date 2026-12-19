import { createMailListDayLabeler } from "@workspace/calendar-core";
import type { MailConversation } from "./conversation-thread";

/** Day heading of each row that starts a new day group, by row id. */
export function mailDayHeadings(
  rows: readonly MailConversation[],
  now: Date,
  timezone?: string,
  weekStartDay?: number,
): Map<string, string> {
  const headings = new Map<string, string>();
  const dayLabel = createMailListDayLabeler(now, timezone, weekStartDay);
  let current: string | null = null;
  for (const row of rows) {
    // Rows are sorted by their newest message, so headings follow that date and never repeat.
    const newest = row.messages.at(-1) ?? row.latestMessage;
    const label = dayLabel(newest.receivedAt);
    if (label !== current) headings.set(row.id, label);
    current = label;
  }
  return headings;
}
