import { isValidEmailAddress } from "@workspace/calendar-core";
import type { JmapEmailMessage, JmapMailbox } from "./types";
import {
  formatAddress,
  formatMessageDate,
  getMailboxDisplayName,
  getMailboxIcon,
  getPrimaryMailboxId,
  isMessageFlagged,
  isMessageRead,
  formatReplyAllRecipientFields,
  sortMailboxes,
  sortMessagesByDate,
  validateComposeInput,
} from "./mail-helpers";

function mailbox(partial: Partial<JmapMailbox> & { id: string }): JmapMailbox {
  return { name: partial.id, ...partial };
}

function message(
  partial: Partial<JmapEmailMessage> & { id: string },
): JmapEmailMessage {
  return { ...partial };
}

describe("formatAddress", () => {
  it("returns the name when present, falling back to the email", () => {
    expect(formatAddress([{ email: "a@b.com", name: "Alice" }])).toBe("Alice");
    expect(formatAddress([{ email: "a@b.com" }])).toBe("a@b.com");
  });

  it("returns Unknown for empty/undefined input", () => {
    expect(formatAddress(undefined)).toBe("Unknown");
    expect(formatAddress([])).toBe("Unknown");
  });

  it("ignores whitespace-only names", () => {
    expect(formatAddress([{ email: "a@b.com", name: "   " }])).toBe("a@b.com");
  });
});

describe("formatMessageDate", () => {
  it("returns an empty string for missing or invalid dates", () => {
    expect(formatMessageDate(undefined, { timeFormat: "24h" })).toBe("");
    expect(formatMessageDate("not-a-date", { timeFormat: "24h" })).toBe("");
  });

  it("returns a non-empty label for a valid date", () => {
    expect(
      formatMessageDate(new Date().toISOString(), { timeFormat: "24h" }).length,
    ).toBeGreaterThan(0);
    expect(
      formatMessageDate("2000-01-02T03:04:05.000Z", { timeFormat: "24h" })
        .length,
    ).toBeGreaterThan(0);
  });

  it("returns a fuller timestamp for style=full", () => {
    const compact = formatMessageDate("2000-01-02T03:04:05.000Z", {
      timeFormat: "24h",
    });
    const full = formatMessageDate("2000-01-02T03:04:05.000Z", {
      timeFormat: "24h",
      style: "full",
    });
    expect(full.length).toBeGreaterThan(compact.length);
  });

  it("follows the user's clock preference instead of the device locale", () => {
    const receivedAt = "2000-01-02T15:04:05.000Z";
    const options = { timezone: "UTC", style: "full" } as const;
    expect(
      formatMessageDate(receivedAt, { ...options, timeFormat: "24h" }),
    ).toMatch(/15:04$/);
    expect(
      formatMessageDate(receivedAt, { ...options, timeFormat: "12h" }),
    ).toMatch(/3:04 PM$/);
  });

  it("changes compact labels when switching time zones at New Year", () => {
    const nativeIntl = Intl;
    jest.useFakeTimers().setSystemTime(new Date("2026-01-01T01:00:00Z"));
    // Sinon assumes formatRange exists, but native Jest removes it to match Hermes.
    Object.assign(globalThis, { Intl: nativeIntl });
    try {
      const received = "2025-12-31T23:00:00Z";
      const options = { timeFormat: "24h" } as const;
      expect(formatMessageDate(received, { ...options, timezone: "UTC" })).toContain("2025");
      expect(formatMessageDate(received, { ...options, timezone: "America/New_York" })).toBe("18:00");
    } finally {
      jest.useRealTimers();
    }
  });

  it("shows only the clock time for messages received today", () => {
    const now = new Date();
    now.setUTCHours(18, 30, 0, 0);
    expect(
      formatMessageDate(now.toISOString(), {
        timezone: "UTC",
        timeFormat: "24h",
      }),
    ).toBe("18:30");
  });
});

describe("read/flag helpers", () => {
  it("detects the $seen keyword", () => {
    expect(isMessageRead(message({ id: "1", keywords: { $seen: true } }))).toBe(
      true,
    );
    expect(isMessageRead(message({ id: "1" }))).toBe(false);
    expect(
      isMessageRead(message({ id: "1", keywords: { $flagged: true } })),
    ).toBe(false);
  });

  it("detects the $flagged keyword", () => {
    expect(
      isMessageFlagged(message({ id: "1", keywords: { $flagged: true } })),
    ).toBe(true);
    expect(isMessageFlagged(message({ id: "1" }))).toBe(false);
  });
});

describe("sortMessagesByDate", () => {
  it("sorts newest first without mutating the input", () => {
    const input = [
      message({ id: "old", receivedAt: "2020-01-01T00:00:00.000Z" }),
      message({ id: "new", receivedAt: "2024-01-01T00:00:00.000Z" }),
      message({ id: "none" }),
    ];
    const sorted = sortMessagesByDate(input);
    expect(sorted.map((m) => m.id)).toEqual(["new", "old", "none"]);
    expect(input.map((m) => m.id)).toEqual(["old", "new", "none"]);
  });
});

describe("getPrimaryMailboxId", () => {
  it("finds a mailbox by role", () => {
    const mailboxes = [
      mailbox({ id: "mb1", role: "inbox" }),
      mailbox({ id: "mb2", role: "sent" }),
    ];
    expect(getPrimaryMailboxId(mailboxes, "sent")).toBe("mb2");
    expect(getPrimaryMailboxId(mailboxes, "trash")).toBeNull();
  });
});

describe("sortMailboxes", () => {
  it("orders well-known roles first then alphabetically", () => {
    const mailboxes = [
      mailbox({ id: "z", name: "Zeta", role: null }),
      mailbox({ id: "trash", name: "Trash", role: "trash" }),
      mailbox({ id: "inbox", name: "Inbox", role: "inbox" }),
      mailbox({ id: "a", name: "Alpha", role: null }),
      mailbox({ id: "sent", name: "Sent", role: "sent" }),
    ];
    expect(sortMailboxes(mailboxes).map((m) => m.id)).toEqual([
      "inbox",
      "sent",
      "trash",
      "a",
      "z",
    ]);
  });

  it("does not mutate the input array", () => {
    const mailboxes = [
      mailbox({ id: "sent", role: "sent" }),
      mailbox({ id: "inbox", role: "inbox" }),
    ];
    sortMailboxes(mailboxes);
    expect(mailboxes.map((m) => m.id)).toEqual(["sent", "inbox"]);
  });

  it("prefers JMAP sortOrder when any mailbox has one", () => {
    const mailboxes = [
      mailbox({ id: "inbox", name: "Inbox", role: "inbox", sortOrder: 2 }),
      mailbox({ id: "custom", name: "Projects", role: null, sortOrder: 0 }),
      mailbox({ id: "sent", name: "Sent", role: "sent", sortOrder: 1 }),
    ];
    expect(sortMailboxes(mailboxes).map((entry) => entry.id)).toEqual([
      "custom",
      "sent",
      "inbox",
    ]);
  });
});

describe("getMailboxDisplayName", () => {
  it("shows Spam for junk/spam role mailboxes", () => {
    expect(getMailboxDisplayName(mailbox({ id: "x", name: "Junk Mail", role: "junk" }))).toBe(
      "Spam",
    );
    expect(getMailboxDisplayName(mailbox({ id: "x", name: "Spam", role: "spam" }))).toBe(
      "Spam",
    );
    expect(getMailboxDisplayName(mailbox({ id: "x", name: "Inbox", role: "inbox" }))).toBe(
      "Inbox",
    );
  });
});

describe("getMailboxIcon", () => {
  it.each([
    ["inbox", "inbox"],
    ["sent", "send"],
    ["drafts", "edit-3"],
    ["archive", "archive"],
    ["junk", "alert-octagon"],
    ["spam", "alert-octagon"],
    ["trash", "trash-2"],
  ])("maps role %s to icon %s", (role, icon) => {
    expect(getMailboxIcon(mailbox({ id: "x", role }))).toBe(icon);
  });

  it("falls back to folder for unknown/absent roles", () => {
    expect(getMailboxIcon(mailbox({ id: "x", role: "custom" }))).toBe("folder");
    expect(getMailboxIcon(mailbox({ id: "x" }))).toBe("folder");
  });
});

describe("isValidEmailAddress", () => {
  it("accepts well-formed addresses", () => {
    expect(isValidEmailAddress("user@example.com")).toBe(true);
    expect(isValidEmailAddress("  user.name+tag@sub.example.co  ")).toBe(true);
  });

  it("accepts display-name addresses", () => {
    expect(isValidEmailAddress("User Two <user2@solace.onl>")).toBe(true);
  });

  it("rejects malformed addresses", () => {
    expect(isValidEmailAddress("user")).toBe(false);
    expect(isValidEmailAddress("user@host")).toBe(false);
    expect(isValidEmailAddress("user @example.com")).toBe(false);
    expect(isValidEmailAddress("")).toBe(false);
  });
});

describe("validateComposeInput", () => {
  it("parses recipient fields and reports no errors when valid", () => {
    const result = validateComposeInput({
      to: "a@x.com, b@x.com",
      cc: "c@x.com",
      bcc: "",
      subject: "Hello",
    });
    expect(result.to).toEqual(["a@x.com", "b@x.com"]);
    expect(result.cc).toEqual(["c@x.com"]);
    expect(result.bcc).toEqual([]);
    expect(result.errors).toEqual({});
  });

  it("requires at least one recipient", () => {
    const result = validateComposeInput({ to: "", subject: "Hi" });
    expect(result.errors.to).toBeDefined();
  });

  it("flags invalid email addresses", () => {
    const result = validateComposeInput({
      to: "a@x.com, not-an-email",
      subject: "Hi",
    });
    expect(result.errors.recipients).toContain("not-an-email");
  });
});

describe("formatReplyAllRecipientFields", () => {
  it("puts the sender on To and other recipients on Cc, excluding the current user", () => {
    expect(
      formatReplyAllRecipientFields(
        message({
          id: "m-1",
          from: [{ email: "sender@example.com", name: "Sender" }],
          to: [
            { email: "me@example.com" },
            { email: "alex@example.com" },
          ],
          cc: [{ email: "blair@example.com" }],
        }),
        { fromEmail: "me@example.com" },
      ),
    ).toEqual({
      to: "sender@example.com",
      cc: "alex@example.com, blair@example.com",
    });
  });

  it("uses the original To/Cc when the current user sent the message", () => {
    expect(
      formatReplyAllRecipientFields(
        message({
          id: "m-2",
          from: [{ email: "me@example.com" }],
          to: [{ email: "alex@example.com" }],
          cc: [{ email: "blair@example.com" }],
        }),
        { fromEmail: "me@example.com" },
      ),
    ).toEqual({
      to: "alex@example.com",
      cc: "blair@example.com",
    });
  });

  it("replies to Reply-To and leaves out the SimpleLogin alias and other identities", () => {
    expect(
      formatReplyAllRecipientFields(
        message({
          id: "m-3",
          from: [{ email: "shop@example.com" }],
          replyTo: [{ email: "shop_at_example_com_x@simplelogin.co" }],
          to: [{ email: "shop.x@alias.example.net" }],
          cc: [{ email: "alex@example.com" }, { email: "work@example.com" }],
          "header:Authentication-Results:asRaw:all": ["mx.solace.test; dkim=pass header.d=simplelogin.co"],
          "header:X-Solace-SimpleLogin:asText": "forward",
          "header:X-SimpleLogin-Envelope-To:asAddresses": [
            { email: "shop.x@alias.example.net" },
          ],
        }),
        {
          fromEmail: "me@example.com",
          identities: [{ email: "me@example.com" }, { email: "work@example.com" }],
        },
      ),
    ).toEqual({
      to: "shop_at_example_com_x@simplelogin.co",
      cc: "alex@example.com",
    });
  });
});
