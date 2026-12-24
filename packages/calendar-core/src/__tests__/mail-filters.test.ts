import { describe, expect, it } from "@jest/globals";
import {
  applyMailFilterChange,
  buildMailFiltersSetCalls,
  confirmMailFiltersSet,
  MailFilterError,
  onlyInMailFilterState,
  parseMailFilterFolders,
  parseMailFilters,
  remainingMailFilterCalls,
  withPendingMailFilterChanges,
  type MailFilterChange,
  type MailFilters,
} from "../mail-filters";
import type { MailRule } from "../mail-rules";
import type { JmapMethodCallLike } from "../mail-server-policy";

const RULE: MailRule = { from: ["@shop.example"], to: [], mailingList: null, moveTo: "h", markRead: false };
const FOLDERS = [{ id: "a", name: "Inbox", role: "inbox" }, { id: "h", name: "Receipts", role: null }];
const EMPTY: MailFilters = { blocked: [], allowed: [], rules: [], guards: [], folders: FOLDERS, otherScript: false, state: "s1" };

function answers(scripts: object[] = []): JmapMethodCallLike[] {
  return [
    ["SieveScript/get", { state: "s1", list: scripts }, "g1"],
    ["x:BlockedSender/get", { list: [{ id: "1", address: "@spam.example" }] }, "g2"],
    ["x:SafeSender/get", { list: [] }, "g3"],
    ["x:MailRule/get", { list: [] }, "g4"],
    ["Mailbox/get", { state: "s1", list: FOLDERS }, "g5"],
  ];
}

describe("parseMailFilters", () => {
  it("notices a script another app activated, and only an active one", () => {
    const otherScript = (script: object) => parseMailFilters(answers([script]), FOLDERS).otherScript;
    expect(otherScript({ name: "managed", isActive: true })).toBe(false);
    expect(otherScript({ name: "vacation", isActive: false })).toBe(false);
    expect(otherScript({ name: "phone", isActive: true })).toBe(true);
    expect(otherScript({ isActive: true })).toBe(true);
  });

  it("refuses an answer it cannot read instead of showing empty lists", () => {
    const unreadable: JmapMethodCallLike[][] = [
      [["error", { type: "unknownMethod" }, "g1"]],
      [["x:MailRule/get", { list: [{ id: "a" }] }, "g4"], ...answers()],
      // What a save looked up is no list of what is stored.
      [["x:MailRule/get", { list: [] }, "r-ids"], ...answers().filter(([, , id]) => id !== "g4"), ["error", { type: "serverFail" }, "g4"]],
      answers([{ name: "phone" }]),
      answers([{ name: "phone", isActive: "yes" }]),
    ];
    for (const responses of unreadable) expect(() => parseMailFilters(responses, FOLDERS)).toThrow(MailFilterError);
    expect(() => parseMailFilterFolders([["Mailbox/get", { list: [{ id: "a" }] }, "g5"]])).toThrow(MailFilterError);
    expect(parseMailFilterFolders(answers()).list).toEqual(FOLDERS);
  });
});

describe("applyMailFilterChange", () => {
  const two = [RULE, { ...RULE, markRead: true }].reduce(
    (filters, rule, index) => {
      const next = applyMailFilterChange(filters, { type: "saveRule", id: null, rule });
      return { ...next, rules: next.rules.map((entry, at) => (at === index ? { ...entry, id: `r${index}` } : entry)) };
    },
    EMPTY,
  );
  const ids = (filters: MailFilters) => filters.rules.map(({ id }) => id);

  it("adds rules last and moves them to a place", () => {
    expect(ids(two)).toEqual(["r0", "r1"]);
    expect(ids(applyMailFilterChange(two, { type: "moveRule", id: "r1", to: 0 }))).toEqual(["r1", "r0"]);
    expect(ids(applyMailFilterChange(two, { type: "moveRule", id: "r0", to: 1 }))).toEqual(["r1", "r0"]);
    expect(ids(applyMailFilterChange(two, { type: "moveRule", id: "r0", to: 9 }))).toEqual(["r1", "r0"]);
    expect(ids(applyMailFilterChange(two, { type: "deleteRule", id: "r0", opened: RULE }))).toEqual(["r1"]);
  });

  it("deletes a rule only as it was when its owner chose to", () => {
    const remove = (filters: MailFilters, id: string, opened?: MailRule | string) => () => applyMailFilterChange(filters, { type: "deleteRule", id, opened });
    expect(remove(two, "r0", { ...RULE, markRead: true })).toThrow("wasn't deleted. Open it again");
    expect(remove(two, "r0", "theirs")).toThrow("wasn't deleted");
    const foreign = (header: string) => parseMailFilters([...answers().filter(([, , id]) => id !== "g4"), ["x:MailRule/get", {
      list: [{ id: "f", name: "theirs", isEnabled: true, position: 1, conditions: { matchAll: { 0: { "@type": "HeaderExists", header } } }, actions: { stopProcessing: true } }],
    }, "g4"]], FOLDERS);
    const opened = foreign("x-one").rules[0]?.foreign;
    expect(ids(remove(foreign("x-one"), "f", opened)())).toEqual([]);
    expect(remove(foreign("x-two"), "f", opened)).toThrow("wasn't deleted. Check it in the app that made it");
    expect(remove(foreign("x-one"), "f", RULE)).toThrow("wasn't deleted");
  });

  it("refuses to change a rule that is gone or that another app made", () => {
    expect(() => applyMailFilterChange(two, { type: "enableRule", id: "zz", enabled: false })).toThrow("already deleted");
    const foreign = { ...EMPTY, rules: [{ id: "f", enabled: true, position: 1, rule: null }] };
    expect(() => applyMailFilterChange(foreign, { type: "saveRule", id: "f", rule: RULE, opened: RULE })).toThrow("outside Solace");
  });

  it("keeps what another device changed in a rule since its form opened", () => {
    const mine = { ...RULE, from: ["@mine.example"] };
    const save = (rule: MailRule, opened: MailRule) => applyMailFilterChange(two, { type: "saveRule", id: "r0", rule, opened });
    expect(save(mine, RULE).rules[0]?.rule).toEqual(mine);
    expect(() => save(mine, { ...RULE, to: ["old@shop.example"] })).toThrow("has changed since you opened it, so your version wasn't saved");
    // The first answer got lost, so the same save arrives twice.
    expect(save(RULE, mine)).toEqual(two);
  });

  it("adds the same rule once when its first answer got lost, and again when the first one is off", () => {
    const again: MailFilterChange = { type: "saveRule", id: null, rule: { ...RULE } };
    expect(applyMailFilterChange(two, again)).toEqual(two);
    const off = applyMailFilterChange(two, { type: "enableRule", id: "r0", enabled: false });
    expect(applyMailFilterChange(off, again).rules).toHaveLength(3);
  });

  it("refuses a rule whose folder was deleted meanwhile", () => {
    const gone: MailFilterChange = { type: "saveRule", id: null, rule: { ...RULE, moveTo: "zz" } };
    expect(() => applyMailFilterChange(EMPTY, gone)).toThrow("no longer exists");
  });

  it("shows changes on their way, except a rule's own form, and skips one that no longer fits", () => {
    const shown = withPendingMailFilterChanges(two, [
      { type: "sender", entry: "eve@shop.example", list: "blocked" },
      { type: "moveRule", id: "r1", to: 0 },
      { type: "deleteRule", id: "zz", opened: RULE },
      { type: "saveRule", id: null, rule: { ...RULE, markRead: true, to: ["me@shop.example"] } },
    ]);
    expect(shown.blocked.map(({ address }) => address)).toEqual(["eve@shop.example"]);
    expect(ids(shown)).toEqual(["r1", "r0"]);
  });
});

describe("saving", () => {
  const blocked: MailFilters = { ...EMPTY, blocked: [{ id: "b1", address: "eve@shop.example" }] };
  const allow = applyMailFilterChange(blocked, { type: "sender", entry: "eve@shop.example", list: "allowed" });

  it("takes an entry out of its old list only in a request after the new list holds it", () => {
    expect(buildMailFiltersSetCalls("acct", blocked, allow)).toEqual([
      [["x:SafeSender/set", { accountId: "acct", create: { s0: { address: "eve@shop.example" } } }, "c-allowed"]],
      [["x:BlockedSender/set", { accountId: "acct", destroy: ["b1"] }, "d-blocked"]],
    ]);
    expect(buildMailFiltersSetCalls("acct", blocked, blocked)).toEqual([]);
  });

  it("takes an entry that two devices listed twice out of one list only", () => {
    const both: MailFilters = { ...blocked, allowed: [{ id: "a1", address: "eve@shop.example" }] };
    const next = applyMailFilterChange(both, { type: "removeSender", entry: "eve@shop.example", list: "blocked" });
    expect(buildMailFiltersSetCalls("acct", both, next)).toEqual([
      [["x:BlockedSender/set", { accountId: "acct", destroy: ["b1"] }, "d-blocked"]],
    ]);
  });

  it("does not save a rule again, only the spam guards that went missing", () => {
    const save: MailFilterChange = { type: "saveRule", id: null, rule: RULE };
    const stored: MailFilters = { ...EMPTY, rules: [{ id: "r9", enabled: true, position: 1, rule: RULE }] };
    const guards = [0, 1].map((index) => ({ id: `g${index}`, index, ready: true }));
    expect(remainingMailFilterCalls("acct", stored, save, true)).toEqual([
      [["x:MailRule/set", { accountId: "acct", create: { guard0: expect.anything(), guard1: expect.anything() }, update: {}, destroy: [] }, "r"]],
    ]);
    expect(remainingMailFilterCalls("acct", { ...stored, guards }, save, true)).toEqual([]);
    // Saving a rule unchanged brings missing guards back too.
    for (const same of [save, { ...save, id: "r9", opened: RULE } as const]) {
      expect(remainingMailFilterCalls("acct", stored, same, false)).toEqual(remainingMailFilterCalls("acct", stored, save, true));
      expect(remainingMailFilterCalls("acct", { ...stored, guards }, same, false)).toEqual([]);
    }
    // Someone else deleted the rule since; that is not undone.
    expect(remainingMailFilterCalls("acct", EMPTY, save, true)).toEqual([]);
  });

  it("ties every step to the state its lists were read in", () => {
    const [, destroy = []] = buildMailFiltersSetCalls("acct", blocked, allow);
    const unchanged = { resultOf: "s", name: "SieveScript/set", path: "/destroyed" };
    expect(onlyInMailFilterState("acct", "s1", destroy)).toEqual([
      ["SieveScript/set", { accountId: "acct", ifInState: "s1" }, "s"],
      ["x:BlockedSender/get", { accountId: "acct", ids: ["b1"], "#properties": unchanged }, "d-blocked-ids"],
      ["x:BlockedSender/set", { accountId: "acct", "#destroy": { resultOf: "d-blocked-ids", name: "x:BlockedSender/get", path: "/list/*/id" } }, "d-blocked"],
    ]);
  });

  it("tells a finished change from a refused one", () => {
    const calls = buildMailFiltersSetCalls("acct", blocked, allow).flat();
    const respond = (created: object, destroyed: object): JmapMethodCallLike[] => [
      ["x:SafeSender/set", { ...created }, "c-allowed"],
      ["x:BlockedSender/set", { ...destroyed }, "d-blocked"],
    ];
    const problem = (responses: JmapMethodCallLike[]): unknown => {
      try {
        return confirmMailFiltersSet(calls, responses) ? null : "conflict";
      } catch (error) {
        return error;
      }
    };
    expect(problem(respond({ created: { s0: { id: "x" } } }, { destroyed: ["b1"] }))).toBeNull();
    expect(problem(respond({ notCreated: { s0: { type: "alreadyExists" } } }, { notDestroyed: { b1: { type: "notFound" } } }))).toBeNull();
    // The entry was gone before the save could name it.
    expect(problem([["x:BlockedSender/get", { list: [], notFound: ["b1"] }, "d-blocked-ids"], ...respond({ created: { s0: { id: "x" } } }, { destroyed: [] })])).toBeNull();
    expect(problem(respond({ notCreated: { s0: { type: "forbidden" } } }, {}))).toBe("conflict");
    expect(problem(respond({ notCreated: { s0: { type: "invalidProperties", description: "raw server text" } } }, {}))).toMatchObject({
      message: "The mail server refused this change.",
    });
    expect(problem([["error", { type: "serverFail" }, "c-allowed"]])).toMatchObject({ name: "MailFilterError" });
    expect(problem([["error", { type: "stateMismatch" }, "s"], ["error", { type: "invalidResultReference" }, "c-allowed"]])).toBe("conflict");
    // An answer that confirms nothing, or names no new entry, is not a saved change.
    expect(problem(respond({ created: { s0: null } }, { destroyed: ["b1"] }))).toBeInstanceOf(MailFilterError);
    expect(problem(respond({ created: { s0: {} } }, { destroyed: ["b1"] }))).toBeInstanceOf(MailFilterError);
    expect(problem(respond({}, { destroyed: ["b1"] }))).toBeInstanceOf(MailFilterError);
    expect(problem(respond({ created: { s0: { id: "x" } } }, { destroyed: [] }))).toBeInstanceOf(MailFilterError);
    const update: JmapMethodCallLike = ["x:MailRule/set", { accountId: "acct", create: {}, update: { r0: { isEnabled: false } }, destroy: [] }, "r"];
    expect(confirmMailFiltersSet([update], [["x:MailRule/set", { updated: { r0: null } }, "r"]])).toBe(true);
    expect(() => confirmMailFiltersSet([update], [["x:MailRule/set", { updated: null }, "r"]])).toThrow("didn't save");
  });
});
