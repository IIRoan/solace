import { expect, it } from "@jest/globals";
import {
  collectOwnMailAddresses,
  mailSignerAddress,
  resolveMailSenderKeySource,
} from "../mail-sender-verification";

it("matches exact normalized own primary/custom-domain aliases before directory policy", () => {
  const ownAddresses = collectOwnMailAddresses([
    " Alice@Solace.Test ",
    "alias@custom.test",
    "alice@solace.test",
    undefined,
    "",
  ]);
  expect(ownAddresses).toEqual(["alice@solace.test", "alias@custom.test"]);
  for (const senderEmail of ["alice@solace.test", " Alias@Custom.Test "]) {
    expect(
      resolveMailSenderKeySource({
        senderEmail,
        ownAddresses,
        internalDomain: "solace.test",
      }),
    ).toBe("self");
  }
});

it("checks the user's own plus addresses with their own key", () => {
  expect(
    resolveMailSenderKeySource({
      senderEmail: "Alice+Orders@solace.test",
      ownAddresses: ["alice@solace.test"],
      internalDomain: "solace.test",
    }),
  ).toBe("self");
});

it.each([
  ["foreign@solace.test", "directory"],
  ["alice+unlisted@example.com", "external"],
  ["alicea+tag@solace.test", "directory"],
  ["alice@solace.test.attacker.test", "external"],
  ["friend@external.test", "external"],
  ["alice", "none"],
  [undefined, "none"],
])("never turns a non-owned sender into self: %s", (senderEmail, expected) => {
  expect(
    resolveMailSenderKeySource({
      senderEmail,
      ownAddresses: ["alice@solace.test"],
      internalDomain: "solace.test",
    }),
  ).toBe(expected);
});

it("only binds a key to one unambiguous From mailbox", () => {
  const sender = { email: "Alice@Example.test" };
  expect(mailSignerAddress([sender])).toBe("alice@example.test");
  expect(mailSignerAddress([sender, sender])).toBeUndefined();
  expect(mailSignerAddress([])).toBeUndefined();
  for (const email of ["Alice <alice@example.test>", "a@b.test, c@d.test", "a\u202e@b.test", "a\nb@c.test"]) {
    expect(mailSignerAddress([{ email }])).toBeUndefined();
  }
});
