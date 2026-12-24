import { describe, expect, it } from "@jest/globals";
import { resolveQuickReply } from "@/lib/mail/quick-reply";
import type { JmapEmailMessage } from "@/lib/mail/types";

const identities = [
  { id: "a", email: "alex@solace.test", name: "Alex" },
  { id: "w", email: "work@solace.test", name: "Alex at work" },
];
const shop = { email: "shop@example.com", name: "Bookshop" };
const received = (fields: Partial<JmapEmailMessage>): JmapEmailMessage => ({
  id: "m1",
  from: [shop],
  "header:Delivered-To:asAddresses:all": [[{ email: "alex@solace.test" }]],
  ...fields,
});
const reply = (fields: Partial<JmapEmailMessage>, autoSelectReplyIdentity = false) => {
  const { sender, ...rest } = resolveQuickReply(received(fields), { identities, accountEmail: "alex@solace.test", autoSelectReplyIdentity });
  return { from: sender?.email, ...rest };
};

describe("resolveQuickReply", () => {
  it.each([
    ["the user's own address", "alex@solace.test"],
    ["their plus address", "alex+notes@solace.test"],
  ])("has nobody to answer on a message the user sent only to %s", (_, email) => {
    expect(reply({ from: [{ email: "alex@solace.test" }], to: [{ email }] })).toMatchObject({ to: [], toName: null });
  });

  it("goes back to the sender of mail to a masked address, never to that address", () => {
    const masked = "33mlvoaoncwjahoj.aa48g7xuzj6gnzvlsmlj1l9s@solace.test";
    expect(reply({ to: [{ email: masked }], "header:X-Original-To:asAddresses:all": [[{ email: masked }]] })).toEqual({
      from: "alex@solace.test",
      to: ["shop@example.com"],
      toName: "Bookshop",
      seenAs: null,
    });
  });

  it("follows the reply setting, and names the sender whenever it is not the plain address the mail reached", () => {
    const toPlus = { to: [{ email: "alex+orders@solace.test" }] };
    expect(reply(toPlus)).toMatchObject({ from: "alex@solace.test", seenAs: "alex@solace.test" });
    expect(reply(toPlus, true)).toMatchObject({ from: "alex+orders@solace.test", seenAs: "alex+orders@solace.test" });
    const toWork = { to: [{ email: "work@solace.test" }], "header:Delivered-To:asAddresses:all": [[{ email: "work@solace.test" }]] };
    expect(reply(toWork)).toMatchObject({ from: "alex@solace.test", seenAs: "alex@solace.test" });
    expect(reply(toWork, true)).toMatchObject({ from: "work@solace.test", seenAs: null });
    expect(reply({ to: [{ email: "alex@solace.test" }] })).toMatchObject({ from: "alex@solace.test", seenAs: null });
  });

  it("always answers a SimpleLogin forward from the mailbox it reached, seen as the alias", () => {
    const forward = {
      from: [{ email: "shop@example.com", name: "Bookshop" }],
      to: [{ email: "shop-alias@example.com" }],
      "header:Delivered-To:asAddresses:all": [[{ email: "work@solace.test" }]],
      "header:X-Solace-SimpleLogin:asText": "forward",
      "header:X-SimpleLogin-Envelope-To:asAddresses": [{ email: "shop-alias@example.com" }],
    };
    expect(reply(forward)).toMatchObject({ from: "work@solace.test", seenAs: "shop-alias@example.com" });
  });
});
