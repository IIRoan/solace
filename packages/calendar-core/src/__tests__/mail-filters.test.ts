import { describe, expect, it } from "@jest/globals";
import {
  applyMailFilterChange,
  assertMailFiltersSet,
  buildMailFiltersSetCalls,
  MailFilterError,
  onlyInMailFilterState,
  parseMailFilterFolders,
  parseMailFilters,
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
    ["x:BlockedSender/get", { list: [{ id: "1", address: "@spam.example" }] }, "g1"],
    ["x:SafeSender/get", { list: [] }, "g2"],
    ["x:MailRule/get", { list: [] }, "g3"],
    ["SieveScript/get", { state: "s1", list: scripts }, "g4"],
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
      [...answers().slice(0, 2), ["x:MailRule/get", { list: [{ id: "a" }] }, "g3"]],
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
    const remove = (filters: MailFilters, id: string, opened: MailRule | null) => () => applyMailFilterChange(filters, { type: "deleteRule", id, opened });
    expect(remove(two, "r0", { ...RULE, markRead: true })).toThrow("wasn't deleted");
    expect(remove(two, "r0", null)).toThrow("wasn't deleted");
    const foreign = { ...EMPTY, rules: [{ id: "f", enabled: true, position: 1, rule: null }] };
    expect(ids(remove(foreign, "f", null)())).toEqual([]);
    expect(remove(foreign, "f", RULE)).toThrow("wasn't deleted");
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
    expect(() => save(mine, { ...RULE, to: ["old@shop.example"] })).toThrow("changed on another device");
    // The first answer got lost, so the same save arrives twice.
    expect(save(RULE, mine)).toBe(two);
  });

  it("adds the same rule once when its first answer got lost, and again when the first one is off", () => {
    const again: MailFilterChange = { type: "saveRule", id: null, rule: { ...RULE } };
    expect(applyMailFilterChange(two, again)).toBe(two);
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
        assertMailFiltersSet(calls, responses);
        return null;
      } catch (error) {
        return error;
      }
    };
    expect(problem(respond({ created: { s0: { id: "x" } } }, { destroyed: ["b1"] }))).toBeNull();
    expect(problem(respond({ notCreated: { s0: { type: "alreadyExists" } } }, { notDestroyed: { b1: { type: "notFound" } } }))).toBeNull();
    expect(problem(respond({ notCreated: { s0: { type: "forbidden" } } }, {}))).toMatchObject({ retry: true });
    expect(problem(respond({ notCreated: { s0: { type: "invalidProperties", description: "raw server text" } } }, {}))).toMatchObject({
      message: "The mail server refused this change.",
      retry: false,
    });
    expect(problem([["error", { type: "serverFail" }, "c-allowed"]])).toMatchObject({ name: "MailFilterError", retry: false });
    expect(problem([["error", { type: "stateMismatch" }, "s"], ["error", { type: "invalidResultReference" }, "c-allowed"]])).toMatchObject({ retry: true });
    // An answer that confirms nothing, or names no new entry, is not a saved change.
    expect(problem(respond({ created: { s0: null } }, { destroyed: ["b1"] }))).toBeInstanceOf(MailFilterError);
    expect(problem(respond({ created: { s0: {} } }, { destroyed: ["b1"] }))).toBeInstanceOf(MailFilterError);
    expect(problem(respond({}, { destroyed: ["b1"] }))).toBeInstanceOf(MailFilterError);
    expect(problem(respond({ created: { s0: { id: "x" } } }, { destroyed: [] }))).toBeInstanceOf(MailFilterError);
    const update: JmapMethodCallLike = ["x:MailRule/set", { accountId: "acct", create: {}, update: { r0: { isEnabled: false } }, destroy: [] }, "r"];
    expect(() => assertMailFiltersSet([update], [["x:MailRule/set", { updated: { r0: null } }, "r"]])).not.toThrow();
    expect(() => assertMailFiltersSet([update], [["x:MailRule/set", { updated: null }, "r"]])).toThrow("didn't save");
  });
});
