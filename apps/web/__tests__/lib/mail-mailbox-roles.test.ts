import { describe, expect, it } from "@jest/globals";
import {
  canEmptyMailboxRole,
  findInboxMailbox,
  findSpamMailbox,
  getMailboxDisplayName,
  isSpamMailboxRole,
  sortMailboxesForSidebar,
} from "@/lib/mail/mail-mailbox-roles";

const mailboxes = [
  { id: "inbox", name: "Inbox", role: "inbox" },
  { id: "junk", name: "Junk Mail", role: "junk" },
  { id: "trash", name: "Trash", role: "trash" },
] as const;

describe("mail-mailbox-roles", () => {
  it("detects spam mailbox roles", () => {
    expect(isSpamMailboxRole("junk")).toBe(true);
    expect(isSpamMailboxRole("spam")).toBe(true);
    expect(isSpamMailboxRole("inbox")).toBe(false);
  });

  it("finds inbox and spam mailboxes", () => {
    expect(findInboxMailbox([...mailboxes])?.id).toBe("inbox");
    expect(findSpamMailbox([...mailboxes])?.id).toBe("junk");
  });

  it("puts a new account's folders, which all carry the same order, by role and keeps an order someone chose", () => {
    const names = (orders: number[]) =>
      sortMailboxesForSidebar(
        ["Trash", "Junk", "Drafts", "Sent", "Inbox"].map((name, index) => ({
          id: name,
          name,
          role: name.toLowerCase(),
          sortOrder: orders[index],
        })),
      ).map((mailbox) => mailbox.name);
    expect(names([0, 0, 0, 0, 0])).toEqual(["Inbox", "Sent", "Drafts", "Junk", "Trash"]);
    expect(names([0, 1, 2, 3, 4])).toEqual(["Trash", "Junk", "Drafts", "Sent", "Inbox"]);
  });

  it("allows empty only for trash and spam", () => {
    expect(canEmptyMailboxRole("trash")).toBe(true);
    expect(canEmptyMailboxRole("junk")).toBe(true);
    expect(canEmptyMailboxRole("spam")).toBe(true);
    expect(canEmptyMailboxRole("inbox")).toBe(false);
  });

  it("shows Spam for junk/spam role mailboxes", () => {
    expect(getMailboxDisplayName({ name: "Junk Mail", role: "junk" })).toBe(
      "Spam",
    );
    expect(getMailboxDisplayName({ name: "Spam", role: "spam" })).toBe("Spam");
    expect(getMailboxDisplayName({ name: "Inbox", role: "inbox" })).toBe(
      "Inbox",
    );
  });
});
