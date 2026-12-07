import { mailDayHeadings } from "./list-day-headings";
import type { MailConversation } from "./conversation-thread";

const NOW = new Date("2026-12-03T12:00:00Z");
const TIMEZONE = "Europe/Amsterdam";

function row(id: string, ...receivedAt: string[]): MailConversation {
  const messages = receivedAt.map((value, index) => ({
    id: `${id}-${index}`,
    receivedAt: value,
  }));
  return {
    id,
    messages,
    messageIds: messages.map((entry) => entry.id),
    latestMessage: messages[0] ?? { id },
  };
}

describe("mailDayHeadings", () => {
  it("puts one heading on the first row of each day group", () => {
    const headings = mailDayHeadings(
      [
        row("a", "2026-12-03T09:00:00Z"),
        row("b", "2026-12-03T08:00:00Z"),
        row("c", "2026-12-02T08:00:00Z"),
        row("d", "2026-11-17T08:00:00Z"),
        row("e", "2026-11-04T08:00:00Z"),
      ],
      NOW,
      TIMEZONE,
      1,
    );

    expect([...headings]).toEqual([
      ["a", "Today"],
      ["c", "Yesterday"],
      ["d", "November"],
    ]);
  });

  it("follows the newest message of a conversation, which orders the rows", () => {
    const headings = mailDayHeadings(
      [
        row("replied", "2026-11-04T08:00:00Z", "2026-12-03T10:00:00Z"),
        row("today", "2026-12-03T09:00:00Z"),
      ],
      NOW,
      TIMEZONE,
    );

    expect([...headings]).toEqual([["replied", "Today"]]);
  });

  it("has no headings for an empty list", () => {
    expect(mailDayHeadings([], NOW, TIMEZONE).size).toBe(0);
  });
});
