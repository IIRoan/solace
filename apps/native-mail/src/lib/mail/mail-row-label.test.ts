import { mailRowAccessibilityLabel } from "./mail-row-label";

const row = {
  read: true,
  flagged: false,
  name: "Sam Doe",
  subject: "Plans",
  messageCount: 1,
  hasAttachments: false,
  dateLabel: "14:30",
  labelNames: [],
};

describe("mail row accessibility label", () => {
  it("says sender, subject and date for a plain read row", () => {
    expect(mailRowAccessibilityLabel(row)).toBe("Sam Doe: Plans, 14:30");
  });

  it("says everything the row only shows with icons, dots and weight", () => {
    expect(
      mailRowAccessibilityLabel({
        ...row,
        read: false,
        flagged: true,
        messageCount: 3,
        hasAttachments: true,
        labelNames: ["Work", "Travel"],
      }),
    ).toBe("Unread, Starred, Sam Doe: Plans, 3 messages, has attachments, 14:30, labels Work, Travel");
  });
});
