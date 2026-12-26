import { describe, expect, it } from "@jest/globals";
import { resolveReplyAllRecipients, solaceMailboxAddress } from "../mail-addresses";
import {
  addressedMailSenders,
  findMailSender,
  findMailSenderByAddress,
  isMaskedMailAddress,
  listMailSenders,
  parsePlusSenderInput,
  plusSenderBase,
  senderIdentityId,
} from "../mail-sender";
import {
  answersMaskedAddress,
  getInvitationAnswerNotice,
  getSenderNotice,
  MASKED_REPLY_KEYWORD,
  replyTargetName,
  resolveMailCommandFrom,
  resolveMessageForwardFrom,
  resolveMessageReplyFrom,
  resolveMessageReplyRecipients,
  unsubscribeAddress,
} from "../mail-reply-identity";
import { resolveComposeSignature } from "../mail-signatures";

const alex = { id: "a", email: "alex@solace.test", name: "Alex" };
const work = { id: "w", email: "work@solace.test", name: "Work" };
const identities = [alex, work];
/** Made by a disposable Stalwart 1.3.2. */
const MASKED = "33mlvoaoncwjahoj.aa48g7xuzj6gnzvlsmlj1l9s@solace.test";
const OTHER_MASKED = "nvrkr1tvm75clohy.aa4hoegyx04otqvho5uatmv8@solace.test";
const shop = { name: "Shop", email: "hello@shop.example" };
/** What Stalwart notes about the envelope: the plus or masked address it mapped, or nothing for the mailbox itself. */
const sentTo = (email: string | null) => ({
  "header:X-Original-To:asAddresses:all": email ? [[{ email }]] : [],
});
const received = (fields: Record<string, unknown>) => ({
  from: [shop],
  "header:Delivered-To:asAddresses:all": [[{ email: "alex@solace.test" }]],
  ...fields,
});

describe("findMailSender", () => {
  it("derives a plus address from its identity and keeps the identity's name", () => {
    expect(findMailSender(identities, "a")).toBe(alex);
    expect(findMailSender(identities, "a+orders")).toEqual({ ...alex, id: "a+orders", email: "alex+orders@solace.test" });
    expect(senderIdentityId("a+orders")).toBe("a");
  });

  it.each([null, "", "nobody", "nobody+orders", "a+", "a+two words", "a+x@other.example", "a+x\r\nBcc: y", `a+${"x".repeat(60)}`])(
    "has no sender for %p",
    (senderId) => {
      expect(findMailSender(identities, senderId)).toBeNull();
    },
  );
});

describe("findMailSenderByAddress", () => {
  it("matches own addresses in any case", () => {
    expect(findMailSenderByAddress(identities, " Alex@Solace.Test ")).toBe(alex);
    expect(findMailSenderByAddress(identities, "Alex+Orders@Solace.Test")?.email).toBe("alex+orders@solace.test");
    expect(findMailSenderByAddress(identities, "alex+a+b@solace.test")?.id).toBe("a+a+b");
  });

  it.each(["alexa+orders@solace.test", "alex+orders@example.com", "mira+orders@solace.test", MASKED, "alex+@solace.test", undefined])(
    "never finds a sender for %p",
    (address) => {
      expect(findMailSenderByAddress(identities, address)).toBeNull();
    },
  );
});

describe("resolveMessageReplyFrom", () => {
  it("answers from the one plus address the sender wrote to", () => {
    expect(resolveMessageReplyFrom(identities, received({ to: [{ email: "Alex+Orders@solace.test" }] }))).toEqual({ identityId: "a+orders" });
    expect(
      resolveMessageReplyFrom(identities, received({ to: [{ email: "mira@solace.test" }], cc: [{ email: "work+team@solace.test" }] })),
    ).toEqual({ identityId: "w+team" });
  });

  it.each([
    ["two plus addresses", { to: [{ email: "alex+a@solace.test" }, { email: "alex+b@solace.test" }] }],
    ["a plus address beside the real one", { to: [{ email: "alex+a@solace.test" }], cc: [{ email: "alex@solace.test" }] }],
    ["someone else's plus address", { to: [{ email: "mira+a@solace.test" }] }],
    ["an address outside Solace that forwards here", { to: [{ email: "alex+a@example.com" }] }],
    ["a masked address", { to: [{ email: MASKED }] }],
    ["a plus address only named in Bcc", { to: [{ email: "list@example.com" }], bcc: [{ email: "alex+a@solace.test" }] }],
  ])("falls back to the receiving identity for %s", (_case, fields) => {
    expect(resolveMessageReplyFrom(identities, received(fields))).toEqual({ identityId: "a" });
  });

  it("follows up on the user's own message from the address that sent it", () => {
    expect(
      resolveMessageReplyFrom(identities, { from: [{ email: "alex+orders@solace.test" }], to: [shop] }),
    ).toEqual({ identityId: "a+orders" });
  });

  it("never changes who answers a SimpleLogin forward", () => {
    const forward = received({
      to: [{ email: "alex+sl@solace.test" }],
      "header:X-Solace-SimpleLogin:asText": "forward", "header:Authentication-Results:asRaw:all": ["mx.solace.test; dkim=pass header.d=simplelogin.co"],
    });
    expect(resolveMessageReplyFrom(identities, forward)).toEqual({ identityId: "a" });
  });

  it("forwards from the identity itself", () => {
    expect(resolveMessageForwardFrom(identities, received({ to: [{ email: "alex+orders@solace.test" }] }))).toEqual({ identityId: "a" });
  });
});

describe("listMailSenders", () => {
  it("offers every plus address the message involves and the chosen one, once", () => {
    const message = received({ to: [{ email: "alex+a@solace.test" }, { email: "alex+b@solace.test" }, { email: "mira+c@solace.test" }] });
    expect(addressedMailSenders(identities, message).map((sender) => sender.email)).toEqual(["alex+a@solace.test", "alex+b@solace.test"]);
    expect(listMailSenders(identities, "w+x", message).map((sender) => sender.id)).toEqual(["a", "w", "a+a", "a+b", "w+x"]);
    expect(listMailSenders(identities, "a+b", message).map((sender) => sender.id)).toEqual(["a", "w", "a+a", "a+b"]);
    expect(listMailSenders(identities, "gone").map((sender) => sender.id)).toEqual(["a", "w"]);
  });
});

it("offers, but never picks by itself, the plus address a list or a Bcc used", () => {
  const listed = received({ to: [{ email: "news@list.example" }], ...sentTo("alex+news@solace.test") });
  expect(listMailSenders(identities, "a", listed).map(({ id }) => id)).toEqual(["a", "w", "a+news"]);
  expect(resolveMessageReplyFrom(identities, listed)).toEqual({ identityId: "a" });
  const forwarded = { ...listed, "header:X-Solace-SimpleLogin:asText": "forward", "header:Authentication-Results:asRaw:all": ["mx.solace.test; dkim=pass header.d=simplelogin.co"] };
  expect(listMailSenders(identities, "a", forwarded).map(({ id }) => id)).toEqual(["a", "w"]);
  expect(listMailSenders(identities, "a", { ...listed, ...sentTo("mira+news@solace.test") }).map(({ id }) => id)).toEqual(["a", "w"]);
});

describe("parsePlusSenderInput", () => {
  it("accepts what a person would type", () => {
    expect(parsePlusSenderInput(alex, " Book-Club.2026 ")).toEqual({ senderId: "a+book-club.2026" });
    expect(plusSenderBase(identities, "w+x")).toBe(work);
    expect(plusSenderBase([{ id: "p", email: "alex+fixed@solace.test" }, alex], "p")).toBe(alex);
  });

  it.each(["", "two words", "a@b", "-x", "x.", "é", "x".repeat(60)])("explains why %p can't be used", (value) => {
    expect(parsePlusSenderInput(alex, value).error).toEqual(expect.any(String));
  });
});

describe("isMaskedMailAddress", () => {
  it("recognises Stalwart's checksum on Solace domains only", () => {
    expect(isMaskedMailAddress(MASKED.toUpperCase())).toBe(true);
    expect(isMaskedMailAddress(MASKED.replace("solace.test", "example.com"))).toBe(false);
  });

  it.each(["k7qd.maple@solace.test", " K7QD.Maple+shop@SOLACE.TEST ", "2345.maple@solace.test", "k7qd.some_word9@solace.test"])("recognises the short address %p", (address) => {
    expect(isMaskedMailAddress(address)).toBe(true);
    expect(isMaskedMailAddress(address.replace(/solace/i, "example"))).toBe(false);
  });

  it.each([
    "mark.stone@solace.test",
    "k7qd.@solace.test",
    "k7qd.maple.x@solace.test",
    "k7qde.maple@solace.test",
    "k1qd.maple@solace.test",
    "maple.k7qd@solace.test",
    "k7qd@solace.test",
    "john.smith@solace.test",
    "john.0@solace.test",
    "33mlvoaoncwjahoj.aa48g7xuzj6gnzvlsmlj1l9t@solace.test",
    "alex@solace.test",
    "",
    null,
  ])(
    "leaves %p alone",
    (address) => {
      expect(isMaskedMailAddress(address)).toBe(false);
    },
  );
});

describe("getSenderNotice", () => {
  it("names the real address before answering mail that came to a masked address", () => {
    expect(getSenderNotice({ identities, recipients: [shop.email], fromEmail: "alex@solace.test", message: received({ to: [{ email: MASKED }] }) })).toBe(
      "You got this at a masked address, which can't send. The recipient will see alex@solace.test.",
    );
  });

  it("does the same for a short address, which only Delivered-To names when a list or a Bcc used it", () => {
    const deliveredTo = (email: string) => ({ ...sentTo(null), "header:Delivered-To:asAddresses:all": [[{ email }]] });
    const notice = (email: string) =>
      getSenderNotice({
        identities,
        recipients: [shop.email],
        fromEmail: "alex@solace.test",
        message: received({ to: [{ email: "customers@shop.example" }], ...deliveredTo(email) }),
      });
    expect(notice("k7qd.maple@solace.test")).toContain("masked address");
    expect(notice("work@solace.test")).toBeNull();
  });

  it("warns when a list or a Bcc used the masked address, which To never names", () => {
    const message = received({ to: [{ email: "customers@shop.example" }], ...sentTo(MASKED) });
    expect(getSenderNotice({ identities, recipients: [shop.email], fromEmail: "alex@solace.test", message })).toContain("will see alex@solace.test");
  });

  it("warns when the server noted a masked address, whatever other addresses of the user the mail names", () => {
    const message = received({ to: [{ email: MASKED }, { email: "ben@example.com" }], cc: [{ email: "alex+orders@solace.test" }], ...sentTo(MASKED) });
    expect(getSenderNotice({ identities, recipients: [shop.email], fromEmail: "alex@solace.test", message })).toContain("masked address");
    expect(resolveMessageReplyRecipients(message, { mode: "reply-all", fromEmail: "alex@solace.test", identities })).toEqual({
      to: ["hello@shop.example"],
      cc: ["ben@example.com"],
    });
  });

  it("warns again for a saved reply to such mail, whatever address it was saved with", () => {
    const draft = { from: [{ email: "alex@solace.test" }], to: [shop], keywords: { $draft: true, [MASKED_REPLY_KEYWORD]: true } };
    expect(answersMaskedAddress(identities, draft)).toBe(true);
    expect(answersMaskedAddress(identities, { ...draft, keywords: { $seen: true, [MASKED_REPLY_KEYWORD]: true } })).toBe(true);
    expect(answersMaskedAddress(identities, { ...draft, keywords: { $draft: true } })).toBe(false);
    expect(answersMaskedAddress(identities, received({ to: [{ email: MASKED }] }))).toBe(true);
    expect(answersMaskedAddress(identities, null)).toBe(false);
    expect(getSenderNotice({ identities, recipients: [shop.email], fromEmail: "work@solace.test", draftFrom: "alex@solace.test", draftAnswersMasked: true })).toBe(
      "This answers mail you got at a masked address, which can't send. The recipient will see work@solace.test.",
    );
  });

  it("says when a draft's sender is no longer available", () => {
    expect(getSenderNotice({ identities, recipients: [shop.email], fromEmail: "alex@solace.test", draftFrom: "old@solace.test" })).toBe(
      "You can't send from old@solace.test. This goes out from alex@solace.test.",
    );
    expect(getSenderNotice({ identities, recipients: [shop.email], fromEmail: "alex@solace.test", draftFrom: "alex+x@solace.test" })).toBeNull();
  });

  it("names whoever a reply to a SimpleLogin forward reaches directly", () => {
    const relayed = "reply+abc@simplelogin.co";
    const forward = received({
      to: [{ email: "shop-alias@example.com" }],
      replyTo: [{ email: relayed }],
      cc: [{ email: "ben@example.com" }],
      "header:X-Solace-SimpleLogin:asText": "forward", "header:Authentication-Results:asRaw:all": ["mx.solace.test; dkim=pass header.d=simplelogin.co"],
      "header:X-SimpleLogin-Envelope-To:asAddresses": [{ email: "shop-alias@example.com" }],
    });
    const notice = (recipients: string[], message: typeof forward | null = forward) =>
      getSenderNotice({ identities, fromEmail: "alex@solace.test", message, recipients });
    const { to, cc } = resolveMessageReplyRecipients(forward, { mode: "reply-all", fromEmail: "alex@solace.test", identities });
    expect(notice([...to, ...cc])).toBe("You got this through your alias shop-alias@example.com. ben@example.com will see alex@solace.test.");
    expect(notice([relayed, "ben@example.com", "cara@example.com"])).toContain("ben@example.com and 1 other will see alex@solace.test.");
    expect(notice(["ben@example.com"], received({ ...forward, ...sentTo(MASKED) }))).toContain("ben@example.com will see alex@solace.test.");
    expect(notice([relayed, "Work@solace.test", "ben@exa"])).toBeNull();
    // A reopened draft or an undone send no longer knows the forward it answers.
    expect(notice([relayed, "ben@example.com"], null)).toBe("This goes only partly through SimpleLogin. ben@example.com will see alex@solace.test.");
    expect(notice([relayed], null)).toBeNull();
  });

  it("stays quiet for ordinary mail and someone else's masked address", () => {
    const quiet = [
      received({ to: [{ email: "alex+a@solace.test" }] }),
      received({ to: [{ email: "alex@solace.test" }], cc: [{ email: MASKED }] }),
      received({ from: [{ email: "alex+a@solace.test" }], to: [{ email: MASKED }] }),
      received({ to: [{ email: OTHER_MASKED }], ...sentTo(null) }),
      received({ to: [{ email: OTHER_MASKED }], ...sentTo("alex+a@solace.test") }),
    ];
    for (const message of quiet) expect(getSenderNotice({ identities, recipients: [shop.email], fromEmail: "alex@solace.test", message })).toBeNull();
  });
});

it("names the masked address that is on a list, but the real one an unsubscribe email goes out from", () => {
  const message = received({ to: [{ email: MASKED }] });
  const url = "https://shop.example/u";
  expect(unsubscribeAddress(identities, message, { type: "one-click", url })).toBe(MASKED);
  expect(unsubscribeAddress(identities, message, { type: "mailto", to: "leave@shop.example", subject: "", body: "" })).toBe("alex@solace.test");
  expect(unsubscribeAddress(identities, received({ to: [{ email: "alex+a@solace.test" }] }), { type: "one-click", url })).toBe("alex+a@solace.test");
  expect(unsubscribeAddress(identities, received({ to: [{ email: "news@list.example" }], ...sentTo("alex+news@solace.test") }), { type: "one-click", url })).toBe("alex+news@solace.test");
  expect(unsubscribeAddress([], message, { type: "mailto", to: "leave@shop.example", subject: "", body: "" })).toBeNull();
});

it("sends a list command from the plus address the list has, which a reply never picks by itself", () => {
  const listed = received({ to: [{ email: "news@list.example" }], ...sentTo("alex+news@solace.test") });
  expect(resolveMailCommandFrom(identities, listed)).toEqual({ identityId: "a+news" });
  expect(unsubscribeAddress(identities, listed, { type: "mailto", to: "leave@example.com", subject: "", body: "" })).toBe("alex+news@solace.test");
  expect(resolveMailCommandFrom(identities, { ...listed, ...sentTo(null) })).toEqual({ identityId: "a" });
  expect(resolveMailCommandFrom(identities, { ...listed, ...sentTo("mira+news@solace.test") })).toEqual({ identityId: "a" });
  expect(resolveMailCommandFrom(identities, { ...listed, "header:X-Solace-SimpleLogin:asText": "forward", "header:Authentication-Results:asRaw:all": ["mx.solace.test; dkim=pass header.d=simplelogin.co"] })).toEqual({ identityId: "a" });
});

it("names the address an organiser sees when mail to a masked address is declined", () => {
  const invitation = (fields: Record<string, unknown>) => getInvitationAnswerNotice("Alex@solace.test", identities, received(fields));
  expect(invitation({ to: [{ email: MASKED }] })).toBe(
    "You got this at a masked address, which can't send. If you answer No, the organiser will see alex@solace.test.",
  );
  expect(invitation({ to: [{ email: "alex@solace.test" }] })).toBeNull();
  // The API answers as the signed-in account, whichever identity the mail reached and even while none are loaded.
  const toWork = received({ to: [{ email: MASKED }], "header:Delivered-To:asAddresses:all": [[{ email: "work@solace.test" }]] });
  expect(getInvitationAnswerNotice("alex@solace.test", identities, toWork)).toContain("the organiser will see alex@solace.test.");
  expect(getInvitationAnswerNotice("alex@solace.test", [], toWork)).toContain("the organiser will see alex@solace.test.");
  expect(getInvitationAnswerNotice("alex@solace.test", [], received({ to: [{ email: "alex@solace.test" }, { email: MASKED }] }))).toBeNull();
  expect(getInvitationAnswerNotice(undefined, identities, toWork)).toBeNull();
  expect(getInvitationAnswerNotice("Alex@solace.test", identities, null)).toBeNull();
});

it("warns before declining an invitation SimpleLogin forwarded, because the answer doesn't go back through the alias", () => {
  const forward = {
    "header:X-Solace-SimpleLogin:asText": "forward", "header:Authentication-Results:asRaw:all": ["mx.solace.test; dkim=pass header.d=simplelogin.co"],
    "header:X-SimpleLogin-Envelope-To:asAddresses": [{ email: "shop-alias@example.com" }],
  };
  const toMasked = received({ to: [{ email: "shop-alias@example.com" }], ...forward, ...sentTo(MASKED) });
  expect(getInvitationAnswerNotice("Alex@solace.test", identities, toMasked)).toBe(
    "You got this at a masked address, which can't send. If you answer No, the organiser will see alex@solace.test.",
  );
  expect(getSenderNotice({ identities, recipients: ["reply+abc@simplelogin.co"], fromEmail: "alex@solace.test", message: toMasked })).toBeNull();
  expect(getInvitationAnswerNotice("Alex@solace.test", identities, received({ to: [{ email: "shop-alias@example.com" }], ...forward }))).toBe(
    "You got this through your alias shop-alias@example.com. If you answer No, the organiser will see alex@solace.test.",
  );
});

describe("own addresses in replies", () => {
  it("keeps the user's plus and masked addresses out of Reply all", () => {
    const people = [{ email: "ben@example.com" }, { email: "mira+x@solace.test" }];
    expect(
      resolveMessageReplyRecipients(received({ to: [{ email: "alex+a@solace.test" }, ...people] }), { mode: "reply-all", fromEmail: "alex@solace.test", identities }),
    ).toEqual({ to: ["hello@shop.example"], cc: ["ben@example.com", "mira+x@solace.test"] });
    expect(
      resolveMessageReplyRecipients(received({ to: [{ email: MASKED }, ...people] }), { mode: "reply-all", fromEmail: "alex@solace.test", identities }).cc,
    ).toEqual(["ben@example.com", "mira+x@solace.test"]);
  });

  it("tells the user's masked address from someone else's in Reply all", () => {
    const both = { to: [{ email: OTHER_MASKED }, { email: MASKED }] };
    const replyAll = (fields: Record<string, unknown>) =>
      resolveMessageReplyRecipients(received(fields), { mode: "reply-all", fromEmail: "alex@solace.test", identities }).cc;
    expect(replyAll({ ...both, ...sentTo(MASKED) })).toEqual([OTHER_MASKED]);
    expect(replyAll({ to: [{ email: OTHER_MASKED }], ...sentTo(null) })).toEqual([OTHER_MASKED]);
  });

  it("continues the conversation from a message sent as a plus address", () => {
    expect(
      resolveReplyAllRecipients({ from: [{ email: "alex+a@solace.test" }], to: [shop], currentUserEmail: "alex@solace.test" }),
    ).toEqual({ to: ["hello@shop.example"], cc: [] });
  });

  it("keeps writing to someone else's masked address after the user's own message to it", () => {
    expect(
      resolveMessageReplyRecipients(received({ from: [{ email: "alex@solace.test" }], to: [{ email: MASKED }] }), { mode: "reply", fromEmail: "alex@solace.test", identities }),
    ).toEqual({ to: [MASKED], cc: [] });
  });

  it("treats plus addresses as one mailbox only on Solace", () => {
    expect(solaceMailboxAddress("Mira+News@Solace.Test")).toBe("mira@solace.test");
    expect(solaceMailboxAddress("mira+news@example.com")).toBe("mira+news@example.com");
    expect(solaceMailboxAddress("mira+a+b@solace.test")).toBe("mira@solace.test");
    expect(solaceMailboxAddress("mira+a@example.com@solace.test")).toBe("mira@example.com@solace.test");
  });
});

describe("replyTargetName", () => {
  const input = { fromEmail: alex.email, identities };
  const ann = { email: "ann@example.com", name: "Ann Peer" };

  it.each([
    ["the sender of a received message", { from: [ann], to: [alex] }, "Ann Peer"],
    ["the address when the sender has no name", { from: [{ email: "Ann@Example.com" }], to: [alex] }, "ann@example.com"],
    ["Reply-To instead of the sender", { from: [ann], replyTo: [{ email: "desk@example.com" }], to: [alex] }, "desk@example.com"],
    ["the recipient of the user's own message", { from: [alex], to: [ann] }, "Ann Peer"],
    ["everyone the user's own message went to", { from: [alex], to: [ann, { email: "ben@example.com" }], cc: [{ email: "cy@example.com" }] }, "Ann Peer and 2 others"],
    ["both addresses in Reply-To", { from: [ann], replyTo: [ann, { email: "desk@example.com" }], to: [alex] }, "Ann Peer and 1 other"],
    ["nobody when the user wrote only to themselves", { from: [alex], to: [alex] }, null],
    ["nobody when the user wrote only to their own plus address", { from: [alex], to: [{ email: "alex+notes@solace.test" }] }, null],
  ])("names %s", (_, message, name) => {
    expect(replyTargetName(message, input)).toBe(name);
  });
});

it("signs a plus address with its identity's default signature", () => {
  const settings = {
    signatures: [{ id: "s", name: "Work", body: "Work signature" }],
    signatureDefaults: [{ identityId: "w", newMessage: "s", replyForward: null }],
  };
  expect(resolveComposeSignature(settings, identities, "w+team", "newMessage")?.id).toBe("s");
  expect(resolveComposeSignature(settings, identities, "a+team", "newMessage")).toBeNull();
});
