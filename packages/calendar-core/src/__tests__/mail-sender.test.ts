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
  getSenderNotice,
  resolveMessageForwardFrom,
  resolveMessageReplyFrom,
  resolveMessageReplyRecipients,
} from "../mail-reply-identity";
import { resolveComposeSignature } from "../mail-signatures";

const alex = { id: "a", email: "alex@solace.test", name: "Alex" };
const work = { id: "w", email: "work@solace.test", name: "Work" };
const identities = [alex, work];
/** Made by a disposable Stalwart 1.3.2. */
const MASKED = "33mlvoaoncwjahoj.aa48g7xuzj6gnzvlsmlj1l9s@solace.test";
const shop = { name: "Shop", email: "hello@shop.example" };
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
      "header:X-Solace-SimpleLogin:asText": "forward",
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

  it.each(["john.smith@solace.test", "john.0@solace.test", "33mlvoaoncwjahoj.aa48g7xuzj6gnzvlsmlj1l9t@solace.test", "alex@solace.test", "", null])(
    "leaves %p alone",
    (address) => {
      expect(isMaskedMailAddress(address)).toBe(false);
    },
  );
});

describe("getSenderNotice", () => {
  it("names the real address before answering mail that came to a masked address", () => {
    expect(getSenderNotice({ identities, fromEmail: "alex@solace.test", message: received({ to: [{ email: MASKED }] }) })).toBe(
      "You got this at a masked address, which can't send. Shop will see alex@solace.test.",
    );
  });

  it("says when a draft's sender is no longer available", () => {
    expect(getSenderNotice({ identities, fromEmail: "alex@solace.test", draftFrom: "old@solace.test" })).toBe(
      "You can't send from old@solace.test. This goes out from alex@solace.test.",
    );
    expect(getSenderNotice({ identities, fromEmail: "alex@solace.test", draftFrom: "alex+x@solace.test" })).toBeNull();
  });

  it("stays quiet for ordinary mail, SimpleLogin forwards and someone else's masked address", () => {
    const quiet = [
      received({ to: [{ email: "alex+a@solace.test" }] }),
      received({ to: [{ email: MASKED }], "header:X-Solace-SimpleLogin:asText": "forward" }),
      received({ to: [{ email: "alex@solace.test" }], cc: [{ email: MASKED }] }),
      received({ from: [{ email: "alex+a@solace.test" }], to: [{ email: MASKED }] }),
    ];
    for (const message of quiet) expect(getSenderNotice({ identities, fromEmail: "alex@solace.test", message })).toBeNull();
  });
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
