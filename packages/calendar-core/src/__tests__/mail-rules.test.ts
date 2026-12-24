import { describe, expect, it } from "@jest/globals";
import {
  buildMailRuleSet,
  decodeMailRule,
  EMPTY_MAIL_RULE_FORM,
  mailRuleFolders,
  mailRuleNote,
  mailRuleSummary,
  mailRuleTitle,
  mailRuleToForm,
  parseMailRuleForm,
  readMailRules,
  type MailRule,
  type MailRuleEntry,
  type MailRuleWire,
} from "../mail-rules";
import type { SenderLists } from "../mail-sender-lists";

const NONE: MailRule = { from: [], to: [], mailingList: null, moveTo: null, markRead: false };
const RECEIPTS: MailRule = { ...NONE, to: ["alex+receipts@example.org"], moveTo: "h", markRead: true };
const MAILBOXES = [
  { id: "a", name: "Inbox", role: "inbox" },
  { id: "c", name: "Junk Mail", role: "junk" },
  { id: "h", name: "Receipts", role: null },
];
const NO_LISTS: SenderLists = { blocked: [], allowed: [] };

const entry = (id: string, rule: MailRule | null, enabled = true, position = 1): MailRuleEntry => ({ id, enabled, position, rule });

/** The stored form of what `buildMailRuleSet` creates, with the defaults Stalwart adds and its own key order. */
function stored(id: string, wire: unknown): MailRuleWire {
  const { name, isEnabled, position, conditions, actions } = wire as MailRuleWire;
  return {
    id,
    name,
    isEnabled,
    position,
    conditions: { matchNone: {}, matchAny: {}, matchAll: {}, ...conditions },
    actions: {
      addKeywords: {}, removeKeywords: {}, clearKeywords: false, setImportance: null, redirect: null, reply: null,
      copyTo: {}, moveTo: {}, discard: false, reject: null, stopProcessing: false, ...actions,
    },
  };
}

function saveNew(...rules: MailRule[]): MailRuleWire[] {
  const set = buildMailRuleSet({ rules: [], guards: [] }, rules.map((rule, index) => entry(`r${index}`, rule)));
  return Object.entries(set?.create ?? {}).map(([id, wire]) => stored(id, wire));
}

describe("parseMailRuleForm", () => {
  it("reads several addresses and domains", () => {
    expect(
      parseMailRuleForm({
        ...EMPTY_MAIL_RULE_FORM,
        from: "Orders@Shop.example, news.example; orders@shop.example",
        mailingList: "one",
        listId: "Developers <dev.lists.example.org>",
        moveTo: "h",
      }, MAILBOXES),
    ).toEqual({
      rule: { ...NONE, from: ["orders@shop.example", "@news.example"], mailingList: { id: "dev.lists.example.org" }, moveTo: "h" },
      errors: {},
    });
  });

  it.each([
    ["from", 'x"]{discard;}#@example.com'],
    ["from", "*@example.com"],
    ["from", "a@example.com\r\nBcc: b"],
    ["from", "${header.from}@example.com}"],
    ["to", "example.org"],
    ["to", "alex@example.org (work)"],
    ["listId", 'x>"; keep;'],
    ["listId", "a b"],
    ["listId", ""],
  ] as const)("refuses %s %j", (field, value) => {
    const { rule, errors } = parseMailRuleForm({ ...EMPTY_MAIL_RULE_FORM, mailingList: "one", listId: "x.example", moveTo: "h", [field]: value }, MAILBOXES);
    expect(rule).toBeNull();
    expect(errors[field]).toEqual(expect.any(String));
  });

  it("needs a condition and an action", () => {
    expect(parseMailRuleForm({ ...EMPTY_MAIL_RULE_FORM, moveTo: "h" }, MAILBOXES).errors.form).toContain("Add a sender");
    expect(parseMailRuleForm({ ...EMPTY_MAIL_RULE_FORM, from: "a@example.com" }, MAILBOXES).errors.form).toContain("Choose a folder");
  });

  it("accepts what the server can store in one condition, where a domain takes two values", () => {
    const errors = (field: "from" | "to", count: number, domain: string) => {
      const entries = Array.from({ length: count }, (_, index) => `a${index}${domain}`).join(",");
      return parseMailRuleForm({ ...EMPTY_MAIL_RULE_FORM, [field]: entries, moveTo: "h" }, MAILBOXES).errors;
    };
    expect(errors("from", 32, ".example")).toEqual({});
    expect(errors("from", 33, ".example")).toEqual({ from: "Use at most 64 addresses in one rule. A domain counts as two." });
    expect(errors("from", 64, "@example.com")).toEqual({});
    expect(errors("to", 65, "@example.com")).toEqual({ to: "Use at most 64 addresses in one rule." });
  });

  it("opens a saved rule as the form it came from", () => {
    const rule: MailRule = { ...RECEIPTS, from: ["@shop.example", "a@b.example"], mailingList: { id: "x.example" } };
    expect(parseMailRuleForm(mailRuleToForm(rule), MAILBOXES).rule).toEqual(rule);
  });

  it("asks for another folder when a rule's own one is gone, and never drops the move by itself", () => {
    const form = mailRuleToForm({ ...RECEIPTS, moveTo: "zz" });
    expect(mailRuleFolders(MAILBOXES, form.moveTo).at(-1)).toEqual({ id: "zz", label: "Deleted folder" });
    expect(parseMailRuleForm(form, MAILBOXES)).toEqual({ rule: null, errors: { moveTo: expect.stringContaining("no longer exists") } });
    expect(parseMailRuleForm({ ...form, moveTo: null }, MAILBOXES).rule).toMatchObject({ moveTo: null, markRead: true });
  });
});

describe("stored rules", () => {
  it("sends mailbox ids and no name a person chose, and stops after a move", () => {
    const [created] = saveNew(RECEIPTS);
    expect(created).toMatchObject({
      name: "Solace rule",
      conditions: {
        matchAny: {
          0: { "@type": "RecipientAddress", operator: "is", values: { "alex+receipts@example.org": true } },
          1: { "@type": "ToOrCc", operator: "is", values: { "alex+receipts@example.org": true } },
        },
      },
      actions: { moveTo: { h: true }, addKeywords: { $seen: true }, stopProcessing: true },
    });
    expect(JSON.stringify(created)).not.toContain("Receipts");
  });

  it.each<MailRule>([
    RECEIPTS,
    { ...NONE, from: ["@shop.example", "a@b.example"], markRead: true },
    { ...NONE, mailingList: "any", moveTo: "h" },
    { ...NONE, from: ["a@b.example"], to: ["c@d.example"], mailingList: { id: "dev.lists.example.org" }, moveTo: "a" },
  ])("reads back what it wrote %#", (rule) => {
    const { rules, guards } = readMailRules(saveNew(rule));
    expect(rules.map((item) => item.rule)).toEqual([rule]);
    expect(guards.map(({ index, ready }) => [index, ready])).toEqual([[0, true], [1, true]]);
  });

  it("never takes a rule it could not write itself for its own", () => {
    const [ours] = saveNew(RECEIPTS);
    const [fromDomain] = saveNew({ ...NONE, from: ["@shop.example"], moveTo: "h" });
    if (!ours || !fromDomain) throw new Error("missing rule");
    const variants: Partial<MailRuleWire>[] = [
      { actions: { ...ours.actions, redirect: { address: "x@example.com" } } },
      { actions: { ...ours.actions, stopProcessing: false } },
      { actions: { ...ours.actions, moveTo: { h: true, a: true } } },
      { conditions: { ...ours.conditions, matchNone: { 0: { "@type": "MailingList" } } } },
      { conditions: { ...ours.conditions, matchAll: { 0: { "@type": "Subject", operator: "contains", values: { invoice: true } } } } },
      { conditions: { matchAll: { 0: { "@type": "From", operator: "matches", values: { "*@shop.example": true } } } } },
      { conditions: { matchAll: { 0: { "@type": "From", operator: "matches", values: { "*": true } } } } },
      { conditions: { matchAll: { 0: { "@type": "Header", header: "list-id", operator: "contains", values: { "<a> b>": true } } } } },
      { conditions: {} },
    ];
    for (const variant of variants) expect(decodeMailRule({ ...ours, ...variant })).toBeNull();
    expect(decodeMailRule(fromDomain)).not.toBeNull();
    expect(readMailRules([{ ...ours, name: "Receipts from my phone" }]).rules.map(({ rule }) => rule)).toEqual([null]);
  });
});

describe("buildMailRuleSet", () => {
  const { rules, guards } = readMailRules(saveNew(RECEIPTS, { ...NONE, mailingList: "any", markRead: true }));
  const [first, second] = rules as [MailRuleEntry, MailRuleEntry];

  it("sends only what changed", () => {
    expect(buildMailRuleSet({ rules, guards }, rules)).toBeNull();
    expect(buildMailRuleSet({ rules, guards }, [second, first])).toEqual({
      create: {},
      update: { [first.id]: { position: 2 }, [second.id]: { position: 1 } },
      destroy: [],
    });
    expect(buildMailRuleSet({ rules, guards }, [{ ...first, enabled: false }, second])?.update).toEqual({
      [first.id]: { isEnabled: false },
    });
    expect(buildMailRuleSet({ rules, guards }, [first])).toEqual({ create: {}, update: {}, destroy: [second.id] });
  });

  it("removes the spam guards with the last rule and restores them when another app changed them", () => {
    expect(buildMailRuleSet({ rules, guards }, [])?.destroy).toEqual([first.id, second.id, ...guards.map(({ id }) => id)]);
    const broken = guards.map((guard, index) => ({ ...guard, ready: index > 0 }));
    const repaired = buildMailRuleSet({ rules, guards: broken }, rules);
    expect(Object.keys(repaired?.create ?? {})).toEqual(["guard0"]);
    expect(repaired?.destroy).toEqual([broken[0]?.id]);
  });

  it("only moves or switches a rule made elsewhere, never rewrites it", () => {
    const foreign = entry("f", null, true, 1);
    const change = buildMailRuleSet({ rules: [foreign, { ...first, position: 2 }], guards }, [{ ...first, position: 2 }, { ...foreign, enabled: false }]);
    expect(change?.update).toEqual({ [first.id]: { position: 1 }, f: { position: 2, isEnabled: false } });
    expect(buildMailRuleSet({ rules: [foreign], guards: [] }, [{ ...foreign, enabled: false }])?.create).toEqual({});
  });
});

describe("what a rule shows", () => {
  it("describes a rule by its conditions and actions", () => {
    expect(mailRuleTitle(RECEIPTS)).toBe("To alex+receipts@example.org");
    expect(mailRuleTitle({ ...NONE, from: ["a@b.example", "@c.example", "@d.example"], mailingList: "any" })).toBe(
      "From a@b.example and 2 others, from any mailing list",
    );
    expect(mailRuleSummary(RECEIPTS, MAILBOXES)).toBe("Move to Receipts and mark as read");
    expect(mailRuleSummary({ ...NONE, markRead: true }, MAILBOXES)).toBe("Mark as read");
    expect(mailRuleSummary({ ...NONE, moveTo: "a" }, MAILBOXES)).toBe("Keep in Inbox");
    expect(mailRuleFolders(MAILBOXES, "h")).toEqual([{ id: "a", label: "Inbox" }, { id: "h", label: "Receipts" }]);
  });

  const shop = entry("shop", { ...NONE, from: ["@shop.example"], moveTo: "h" });
  const orders = entry("orders", { ...NONE, from: ["orders@shop.example"], moveTo: "a" });
  const note = (item: MailRuleEntry, all: MailRuleEntry[], lists = NO_LISTS) => mailRuleNote(item, { ...lists, rules: all, folders: MAILBOXES });

  it("explains which earlier rule takes the same mail", () => {
    expect(note(orders, [shop, orders])).toBe("Never runs: rule 1 already takes all of this mail.");
    expect(note(shop, [orders, shop])).toBe("Mail that also fits rule 1 stops there.");
    expect(note(shop, [shop, orders])).toBeNull();
    const receipts = entry("receipts", RECEIPTS);
    const lists = entry("lists", { ...NONE, mailingList: "any", moveTo: "h" });
    expect(note(lists, [shop, receipts, lists])).toBe("Mail that also fits rule 1 or 2 stops there.");
    expect(note(orders, [entry("other", { ...NONE, from: ["@other.example"], moveTo: "h" }), orders])).toBeNull();
  });

  it("leaves out rules that are off, only mark as read, or were made elsewhere", () => {
    expect(note(orders, [{ ...shop, enabled: false }, orders])).toBeNull();
    expect(note(orders, [entry("read", { ...NONE, from: ["@shop.example"], markRead: true }), orders])).toBeNull();
    expect(note(orders, [entry("foreign", null), orders])).toBeNull();
    expect(note({ ...orders, enabled: false }, [shop, { ...orders, enabled: false }])).toBeNull();
  });

  it("says when the folder is gone or the sender is blocked", () => {
    const gone = entry("gone", { ...RECEIPTS, moveTo: "zz" });
    expect(note(gone, [gone])).toContain("folder no longer exists");
    expect(mailRuleSummary({ ...RECEIPTS, moveTo: "zz" }, MAILBOXES)).toBe("Keep in Inbox and mark as read");
    const blocked = { blocked: [{ id: "1", address: "@shop.example" }], allowed: [] };
    expect(note(orders, [orders], blocked)).toBe("You blocked orders@shop.example, so that mail goes to Spam before this rule.");
    const allowed = [{ id: "2", address: "orders@shop.example" }, { id: "3", address: "sam@example.org" }];
    expect(note(shop, [shop], { ...blocked, allowed })).toBe(
      "You blocked shop.example, so that mail goes to Spam before this rule, except verified mail from orders@shop.example.",
    );
  });
});
