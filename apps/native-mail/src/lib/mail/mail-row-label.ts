/** What a screen reader says for a list row: the state its icons, dots and weight show, then sender, subject and date. */
export function mailRowAccessibilityLabel({
  read,
  flagged,
  name,
  subject,
  messageCount,
  hasAttachments,
  dateLabel,
  labelNames,
}: {
  read: boolean;
  flagged: boolean;
  name: string;
  subject: string;
  messageCount: number;
  hasAttachments: boolean;
  dateLabel: string;
  labelNames: string[];
}): string {
  const state = [read ? "" : "Unread, ", flagged ? "Starred, " : ""].join("");
  const details = [
    subject,
    messageCount > 1 ? `${messageCount} messages` : "",
    hasAttachments ? "has attachments" : "",
    dateLabel,
    labelNames.length > 0 ? `labels ${labelNames.join(", ")}` : "",
  ].filter(Boolean);
  return `${state}${name}: ${details.join(", ")}`;
}
