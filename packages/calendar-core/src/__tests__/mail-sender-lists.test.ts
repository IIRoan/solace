import { describe, expect, it } from "@jest/globals";
import {
  describeSenderChange,
  listableSender,
  parseSenderEntry,
  senderChangeAction,
  senderChangeDone,
  senderEntryTargets,
  senderVerdict,
  withSenderEntry,
  type SenderListName,
  type SenderLists,
} from "../mail-sender-lists";

function lists(entries: Partial<Record<SenderListName, string[]>>): SenderLists {
  const list = (name: SenderListName) => (entries[name] ?? []).map((address, index) => ({ id: `${name}${index}`, address }));
  return { blocked: list("blocked"), allowed: list("allowed") };
}

describe("parseSenderEntry", () => {
  it.each([
    [" Alice@Example.com ", "alice@example.com"],
    ["example.com", "@example.com"],
    ["@Sub.Example.com", "@sub.example.com"],
    ["o'brien+news@xn--bcher-kva.example", "o'brien+news@xn--bcher-kva.example"],
  ])("reads %j", (input, value) => {
    expect(parseSenderEntry(input)).toEqual({ value });
  });

  it.each([
    "",
    "alice",
    "com",
    "alice@localhost",
    "alice@@example.com",
    "alice@example.com, bob@example.com",
    "Alice <alice@example.com>",
    "a\r\nb@example.com",
    "a@example.com\nBcc: x@example.com",
    "a\u0000@example.com",
    '"a b"@example.com',
    'a"@example.com',
    "a\\@example.com",
    "*@example.com",
    "?@example.com",
    "*.example.com",
    "@*",
    "a@[192.0.2.1]",
    "a@-example.com",
    "a@example..com",
    '@example.com"]{discard;}#',
    "${header.to}@example.com",
    `${"a".repeat(250)}@example.com`,
  ])("refuses %j", (input) => {
    expect(parseSenderEntry(input)).toEqual({ error: expect.any(String) });
  });

  it("answers at once for a very long pasted text", () => {
    expect(parseSenderEntry(`${"\u00a1".repeat(100_000)} x.example`).error).toContain("name@example.com");
  });

  it("names the form an internationalized domain needs", () => {
    expect(parseSenderEntry("bücher.example").error).toContain("xn--");
    expect(parseSenderEntry("info@bücher.example").error).toContain("xn--");
  });
});

describe("senderVerdict", () => {
  // Every row was also delivered to Stalwart 1.3.2, see apps/stalwart/tests/probe-mail-filters.mts.
  it.each<[string, SenderLists, string, SenderListName | undefined]>([
    ["a domain covers its addresses", lists({ blocked: ["@shop.test"] }), "eve@shop.test", "blocked"],
    ["and its subdomains", lists({ blocked: ["@shop.test"] }), "eve@news.shop.test", "blocked"],
    ["but not a domain that only ends alike", lists({ blocked: ["@shop.test"] }), "eve@workshop.test", undefined],
    ["an address goes before its domain", lists({ blocked: ["eve@shop.test"], allowed: ["@shop.test"] }), "eve@shop.test", "blocked"],
    ["both ways", lists({ blocked: ["@shop.test"], allowed: ["eve@shop.test"] }), "eve@shop.test", "allowed"],
    ["allowed wins between domains", lists({ blocked: ["@news.shop.test"], allowed: ["@shop.test"] }), "eve@news.shop.test", "allowed"],
    ["allowed wins for the same address", lists({ blocked: ["eve@shop.test"], allowed: ["eve@shop.test"] }), "eve@shop.test", "allowed"],
    ["nothing listed", lists({}), "eve@shop.test", undefined],
  ])("%s", (_name, given, sender, list) => {
    expect(senderVerdict(given, sender)?.list).toBe(list);
  });
});

describe("withSenderEntry", () => {
  it("keeps an entry in one list at most", () => {
    const before = lists({ blocked: ["@shop.test", "eve@shop.test"] });
    const allowed = withSenderEntry(before, "eve@shop.test", "allowed");
    expect(allowed.blocked.map(({ address }) => address)).toEqual(["@shop.test"]);
    expect(allowed.allowed.map(({ address }) => address)).toEqual(["eve@shop.test"]);
    expect(withSenderEntry(allowed, "eve@shop.test", null).allowed).toEqual([]);
    expect(withSenderEntry(before, "@shop.test", "blocked")).toEqual(before);
  });
});

describe("describeSenderChange", () => {
  it("names the address or domain it affects and what happens to its mail", () => {
    expect(describeSenderChange(lists({}), "eve@shop.test", "blocked")).toBe(
      "New mail from eve@shop.test goes to Spam, without an auto-reply or rules.",
    );
    expect(describeSenderChange(lists({}), "@shop.test", "allowed")).toBe(
      "New mail from everyone at shop.test, subdomains included, stays out of Spam when the sender is verified.",
    );
    expect(describeSenderChange(lists({ blocked: ["eve@shop.test"] }), "eve@shop.test", null)).toBe(
      "New mail from eve@shop.test gets the usual spam check.",
    );
  });

  it("says when another entry decides instead", () => {
    expect(describeSenderChange(lists({ allowed: ["@shop.test"] }), "@news.shop.test", "blocked")).toContain(
      "stays out of Spam when the sender is verified. shop.test is allowed, and that goes before a blocked domain.",
    );
    expect(
      describeSenderChange(lists({ blocked: ["@shop.test"], allowed: ["eve@shop.test"] }), "eve@shop.test", null),
    ).toContain("goes to Spam, without an auto-reply or rules. This follows from shop.test, which is blocked.");
  });

  it("lists the exceptions to a whole domain", () => {
    expect(describeSenderChange(lists({ allowed: ["a@shop.test", "@news.shop.test"] }), "@shop.test", "blocked")).toContain(
      "Except verified mail from a@shop.test and news.shop.test, which you allowed separately.",
    );
    expect(describeSenderChange(lists({ blocked: ["a@shop.test", "@news.shop.test"] }), "@shop.test", "allowed")).toContain(
      "Except mail from a@shop.test, which you blocked separately. This also lets in news.shop.test, which you blocked.",
    );
  });
});

it("offers a message's sender as an address and as a domain", () => {
  expect(senderEntryTargets("Alice@Example.com")).toEqual({ address: "alice@example.com", domain: "@example.com" });
  expect(senderEntryTargets("undisclosed")).toBeNull();
  expect(senderEntryTargets("example.com")).toBeNull();
});

it("offers no list for the user's own mail or for an address a list can't hold", () => {
  expect(listableSender([{ email: "Eve@Shop.test" }], ["alex@example.org", null])).toBe("eve@shop.test");
  expect(listableSender([{ email: "alex@example.org" }], [" Alex@Example.org "])).toBeNull();
  expect(listableSender([{ email: '"a b"@shop.test' }], [])).toBeNull();
  expect(listableSender([], [])).toBeNull();
  expect(listableSender(null, [])).toBeNull();
});

it("names whether an address or a whole domain is affected", () => {
  expect(senderChangeAction("eve@shop.test", "blocked")).toBe("Block address");
  expect(senderChangeAction("@shop.test", "allowed")).toBe("Allow domain");
  expect(senderChangeAction("@shop.test", null)).toBe("Remove domain");
  expect(senderChangeDone("@shop.test", "blocked")).toBe("Blocked everyone at shop.test.");
  expect(senderChangeDone("eve@shop.test", null)).toBe("Removed eve@shop.test from your lists.");
});
