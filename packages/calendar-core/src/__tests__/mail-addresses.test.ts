import { describe, expect, it } from "@jest/globals";

import {
  canSendCompose,
  isValidEmailAddress,
  normalizeEmailAddress,
  parseAddressList,
  parseRecipientString,
  resolveReplyAllRecipients,
  resolveReplyRecipients,
  shouldEncryptOutgoingMail,
  validateComposeRecipients,
  isAutomatedMailAddress,
  isReservedSystemEmail,
  joinRecipientField,
  splitRecipientField,
} from "../mail-addresses";

describe("mail address parsing", () => {
  it("parses bare email addresses", () => {
    expect(parseRecipientString("user2@solace.onl")).toEqual({
      email: "user2@solace.onl",
    });
  });

  it("parses display-name addresses", () => {
    expect(parseRecipientString("User Two <user2@solace.onl>")).toEqual({
      name: "User Two",
      email: "user2@solace.onl",
    });
  });

  it("parses a long run of spaces in linear time", () => {
    const hostile = `a${" ".repeat(200_000)}x`;
    const started = Date.now();
    expect(parseRecipientString(hostile)).toEqual({ email: hostile.toLowerCase() });
    expect(Date.now() - started).toBeLessThan(200);
    expect(parseRecipientString(`Name${" ".repeat(50)}<A@B.example>`)).toEqual({
      name: "Name",
      email: "a@b.example",
    });
  });

  it("deduplicates parsed address lists", () => {
    expect(
      parseAddressList("user2@solace.onl, User Two <user2@solace.onl>"),
    ).toEqual([{ email: "user2@solace.onl" }]);
  });

  it("normalizes email casing", () => {
    expect(normalizeEmailAddress("  Alice@Solace.Onl ")).toBe(
      "alice@solace.onl",
    );
  });

  it("rejects invalid recipient tokens during compose validation", () => {
    const result = validateComposeRecipients({
      to: "not-an-email",
      subject: "Hello",
    });

    expect(result.errors.recipients).toMatch(/Invalid email address/);
  });

  it("accepts valid multi-recipient compose input", () => {
    const result = validateComposeRecipients({
      to: "user2@solace.onl, Friend <friend@example.com>",
      cc: "cc@solace.onl",
      subject: "Hello",
    });

    expect(result.errors).toEqual({});
    expect(result.to).toEqual([
      { email: "user2@solace.onl" },
      { name: "Friend", email: "friend@example.com" },
    ]);
    expect(result.cc).toEqual([{ email: "cc@solace.onl" }]);
  });

  it("only allows sending complete messages", () => {
    const ready = {
      to: "user2@solace.onl",
      subject: "Hello",
      bodyText: "Hi there",
      attachmentCount: 0,
    };

    expect(canSendCompose(ready)).toBe(true);
    expect(canSendCompose({ ...ready, to: "" })).toBe(false);
    expect(canSendCompose({ ...ready, to: "user2@solace" })).toBe(false);
    expect(canSendCompose({ ...ready, to: "user2@solace.onl, jo" })).toBe(
      false,
    );
    expect(canSendCompose({ ...ready, cc: "nope" })).toBe(false);
    expect(canSendCompose({ ...ready, subject: "  " })).toBe(false);
    expect(canSendCompose({ ...ready, bodyText: " \n " })).toBe(false);
    expect(
      canSendCompose({ ...ready, bodyText: "", attachmentCount: 1 }),
    ).toBe(true);
  });

  it("prefers sender for standard replies", () => {
    expect(
      resolveReplyRecipients({
        from: [{ email: "alice@solace.onl" }],
        to: [{ email: "me@solace.onl" }],
        cc: [{ email: "other@solace.onl" }],
        currentUserEmail: "me@solace.onl",
      }),
    ).toEqual(["alice@solace.onl"]);
  });

  it("encrypts only when every recipient is on the configured domain", () => {
    const domain = "solace.onl";
    expect(
      shouldEncryptOutgoingMail(["alice@solace.onl"], domain),
    ).toBe(true);
    expect(
      shouldEncryptOutgoingMail(["friend@example.com"], domain),
    ).toBe(false);
    expect(
      shouldEncryptOutgoingMail(
        ["alice@solace.onl", "friend@example.com"],
        domain,
      ),
    ).toBe(false);
    expect(shouldEncryptOutgoingMail(["alice@solace.onl"], null)).toBe(false);
    expect(shouldEncryptOutgoingMail([], domain)).toBe(false);
  });

  it("falls back to non-self recipients when replying to own last message", () => {
    expect(
      resolveReplyRecipients({
        from: [{ email: "me@solace.onl" }],
        to: [{ email: "alice@solace.onl" }],
        cc: [{ email: "bob@solace.onl" }],
        currentUserEmail: "me@solace.onl",
      }),
    ).toEqual(["alice@solace.onl", "bob@solace.onl"]);
  });

  it("puts the sender in To and remaining recipients in Cc for reply-all", () => {
    expect(
      resolveReplyAllRecipients({
        from: [{ email: "alice@solace.onl" }],
        to: [{ email: "me@solace.onl" }, { email: "bob@solace.onl" }],
        cc: [{ email: "cara@solace.onl" }],
        currentUserEmail: "me@solace.onl",
      }),
    ).toEqual({
      to: ["alice@solace.onl"],
      cc: ["bob@solace.onl", "cara@solace.onl"],
    });
  });

  it("replies to Reply-To before From, skipping own identities", () => {
    expect(
      resolveReplyRecipients({
        from: [{ email: "alice@example.com" }],
        replyTo: [{ email: "list@example.com" }],
        to: [{ email: "me@solace.onl" }],
        currentUserEmail: "me@solace.onl",
      }),
    ).toEqual(["list@example.com"]);
    expect(
      resolveReplyRecipients({
        from: [{ email: "alice@example.com" }],
        replyTo: [{ email: "alt@solace.onl" }],
        currentUserEmail: "me@solace.onl",
        identityEmails: ["alt@solace.onl"],
      }),
    ).toEqual(["alice@example.com"]);
  });

  it("treats a message from any identity as your own", () => {
    expect(
      resolveReplyRecipients({
        from: [{ email: "alt@solace.onl" }],
        replyTo: [{ email: "alt@solace.onl" }],
        to: [{ email: "alice@example.com" }],
        currentUserEmail: "me@solace.onl",
        identityEmails: ["alt@solace.onl"],
      }),
    ).toEqual(["alice@example.com"]);
  });

  it("drops identities, excluded addresses and the reply target from reply-all Cc", () => {
    expect(
      resolveReplyAllRecipients({
        from: [{ email: "alice@example.com" }],
        replyTo: [{ email: "list@example.com" }],
        to: [{ email: "alias@alias.example.net" }, { email: "list@example.com" }],
        cc: [{ email: "alt@solace.onl" }, { email: "bob@example.com" }],
        currentUserEmail: "me@solace.onl",
        identityEmails: ["alt@solace.onl"],
        excludeEmails: ["ALIAS@alias.example.net"],
      }),
    ).toEqual({ to: ["list@example.com"], cc: ["bob@example.com"] });
  });

  it("uses original To/Cc when reply-all is used on a message you sent", () => {
    expect(
      resolveReplyAllRecipients({
        from: [{ email: "me@solace.onl" }],
        to: [{ email: "alice@solace.onl" }],
        cc: [{ email: "bob@solace.onl" }],
        currentUserEmail: "me@solace.onl",
      }),
    ).toEqual({
      to: ["alice@solace.onl"],
      cc: ["bob@solace.onl"],
    });
  });

  it("detects automated noreply and bounce addresses", () => {
    expect(isAutomatedMailAddress("noreply@solace.onl")).toBe(true);
    expect(isAutomatedMailAddress("no-reply@example.com")).toBe(true);
    expect(isAutomatedMailAddress("mailer-daemon@example.com")).toBe(true);
    expect(isAutomatedMailAddress("admin@solace.onl")).toBe(true);
    expect(isAutomatedMailAddress("alice@example.com")).toBe(false);
  });

  it("detects reserved system email addresses that must never be invited or used by users", () => {
    expect(isReservedSystemEmail("admin@solace.onl")).toBe(true);
    expect(isReservedSystemEmail("ADMIN@SOLACE.ONL")).toBe(true);
    expect(isReservedSystemEmail("admin+tag@solace.onl")).toBe(true);
    expect(isReservedSystemEmail("alert@solace.onl")).toBe(true);
    expect(isReservedSystemEmail("alerts@solace.onl")).toBe(true);
    expect(isReservedSystemEmail("noreply@solace.onl")).toBe(true);
    expect(isReservedSystemEmail("root@solace.onl")).toBe(true);
    expect(isReservedSystemEmail("postmaster@solace.onl")).toBe(true);
    expect(isReservedSystemEmail("security@solace.onl")).toBe(true);
    expect(isReservedSystemEmail("administrator@solace.onl")).toBe(true);
    expect(isReservedSystemEmail("admin@customdomain.com", "customdomain.com")).toBe(true);
    expect(isReservedSystemEmail("alert@customdomain.com", "customdomain.com")).toBe(true);
    expect(isReservedSystemEmail("admin@randomcorp.com")).toBe(true);
    expect(isReservedSystemEmail("root@external.org")).toBe(true);
    expect(isReservedSystemEmail("postmaster@external.org")).toBe(true);

    expect(isReservedSystemEmail("avery@solace.onl")).toBe(false);
    expect(isReservedSystemEmail("alice@example.com")).toBe(false);
    expect(isReservedSystemEmail("user@solace.onl")).toBe(false);
    expect(isReservedSystemEmail("john.doe@solace.onl")).toBe(false);
  });
});

it("rejects hostile dotted addresses without overlapping domain matches", () => {
  const invalid = `a@${"a.".repeat(50_000)}@`;
  const start = performance.now();
  expect(isValidEmailAddress(invalid)).toBe(false);
  expect(validateComposeRecipients({ to: invalid }).errors.recipients).toBeDefined();
  expect(performance.now() - start).toBeLessThan(1_000);
});

describe("recipient field chips", () => {
  it("splits finished addresses from the one being typed and joins them back", () => {
    const value = "Alice <alice@solace.onl>; bob@example.com, ca";
    const field = splitRecipientField(value);
    expect(field).toEqual({ tokens: ["Alice <alice@solace.onl>", "bob@example.com"], draft: "ca" });
    expect(joinRecipientField(field.tokens, field.draft)).toBe("Alice <alice@solace.onl>, bob@example.com, ca");
    expect(splitRecipientField("ali")).toEqual({ tokens: [], draft: "ali" });
    expect(splitRecipientField("alice@solace.onl, ")).toEqual({ tokens: ["alice@solace.onl"], draft: "" });
    expect(joinRecipientField([], "ali")).toBe("ali");
  });
});
