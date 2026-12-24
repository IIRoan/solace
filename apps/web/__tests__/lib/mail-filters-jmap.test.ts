import { describe, expect, it, jest } from "@jest/globals";
import { MAIL_FILTERS_OTHER_SCRIPT, type JmapSession, type MailFilterChange, type MailFilters, type MailRule } from "@workspace/calendar-core";
import { StalwartJmapClient } from "@/lib/mail/jmap-client";

type Call = [method: string, args: Record<string, unknown>, id: string];

const session: JmapSession = {
  apiUrl: "http://localhost:4001/api/mail/jmap/jmap/",
  accounts: { acc1: {} },
  primaryAccounts: { "urn:ietf:params:jmap:mail": "acc1" },
};
const BLOCK: MailFilterChange = { type: "sender", entry: "eve@shop.test", list: "blocked" };
const RULE: MailRule = { from: [], to: ["alex+receipts@example.org"], mailingList: null, moveTo: "h", markRead: false };

const isSave = ([method]: Call) => method.startsWith("x:") && method.endsWith("/set");

/** Answers `get` calls from `held` and hands every save to the test. */
function setup(answerSet: (call: Call) => object, scripts: object[] = [], blocked: object[] = []) {
  const requests: { using: string[]; methodCalls: Call[] }[] = [];
  const held: Record<string, object[]> = {
    "x:BlockedSender/get": blocked, "SieveScript/get": scripts, "Mailbox/get": [{ id: "h", name: "enc1.sealed", role: null }],
  };
  const fetcher = jest.fn(async (_url: string, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as { using: string[]; methodCalls: Call[] };
    requests.push(request);
    const methodResponses = request.methodCalls.map((call): Call => {
      const [method, , id] = call;
      return isSave(call) ? [method, answerSet(call) as Record<string, unknown>, id] : [method, { state: "s1", list: held[method] ?? [] }, id];
    });
    return new Response(JSON.stringify({ methodResponses }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const client = new StalwartJmapClient({
    baseUrl: "http://localhost:4001/api/mail/jmap", accessToken: "synthetic", fetcher,
    getMailboxNameCipher: async () => ({
      seal: async () => "enc1.sealed", open: async () => "Receipts", inspect: async () => ({ kind: "current" as const, name: "Receipts" }),
    }),
  });
  const sets = () => requests.flatMap(({ methodCalls }) => methodCalls.filter(isSave));
  return { client, held, sets, requests };
}

type Item = Record<string, unknown> & { id: string };

/** A mailbox two devices share, with the parts of Stalwart a save relies on: its state, failing references and saves that replace whole properties. */
function sharedMailbox() {
  const items: Record<string, Item[]> = { "x:BlockedSender": [], "x:SafeSender": [], "x:MailRule": [], Mailbox: [{ id: "h", name: "Receipts", role: null }] };
  let saves = 0;
  const state = () => `s${saves}`;
  const run = (calls: Call[]): Call[] => calls.reduce<Call[]>((responses, [method, raw, id]) => {
    const args: Record<string, unknown> = { ...raw };
    const refuse = (type: string): Call[] => [...responses, ["error", { type }, id]];
    for (const [key, value] of Object.entries(raw).filter(([name]) => name.startsWith("#"))) {
      const { resultOf, name } = value as { resultOf: string; name: string };
      const source = responses.find((response) => response[0] === name && response[2] === resultOf)?.[1];
      if (!source) return refuse("invalidResultReference");
      args[key.slice(1)] = ((source.list ?? []) as Item[]).map((item) => item.id);
    }
    const [object = "", verb] = method.split("/");
    if (object === "SieveScript") {
      if (verb === "set" && args.ifInState !== state()) return refuse("stateMismatch");
      return [...responses, [method, { state: state(), list: [] }, id]];
    }
    const list = items[object] ?? [];
    if (verb === "get") {
      const ids = args.ids as string[] | null | undefined;
      return [...responses, [method, { state: "m1", list: ids ? list.filter((item) => ids.includes(item.id)) : [...list] }, id]];
    }
    saves += 1;
    const { create = {}, update = {}, destroy = [] } = args as { create?: Record<string, object>; update?: Record<string, object>; destroy?: string[] };
    const created = Object.fromEntries(Object.entries(create).map(([key]) => [key, { id: `${key}-${saves}` }]));
    items[object] = [
      ...list.filter((item) => !destroy.includes(item.id)).map((item) => ({ ...item, ...update[item.id] })),
      ...Object.entries(create).map(([key, value]) => ({ ...value, id: `${key}-${saves}` })),
    ];
    return [...responses, [method, { created, updated: Object.fromEntries(Object.keys(update).map((key) => [key, null])), destroyed: destroy }, id]];
  }, []);

  /** One signed-in device; `beforeSave` runs once, after it read the filters and before its save arrives. */
  const device = (beforeSave?: () => Promise<unknown>) => {
    let interrupt = beforeSave;
    return new StalwartJmapClient({
      baseUrl: "http://localhost:4001/api/mail/jmap", accessToken: "synthetic", getMailboxNameCipher: async () => null,
      fetcher: async (_url: string, init?: RequestInit) => {
        const { methodCalls } = JSON.parse(String(init?.body)) as { methodCalls: Call[] };
        if (methodCalls.some(isSave)) {
          const first = interrupt;
          interrupt = undefined;
          await first?.();
        }
        return new Response(JSON.stringify({ methodResponses: run(methodCalls) }), { status: 200, headers: { "Content-Type": "application/json" } });
      },
    });
  };
  /** Both devices read the same filters, then `first` is saved just before `second`. */
  const race = (first: MailFilterChange, second: MailFilterChange) =>
    device(() => device().changeMailFilters(session, first)).changeMailFilters(session, second);
  return { device, race, read: () => device().getMailFilters(session) };
}

describe("sender lists and rules over JMAP", () => {
  it("changes the owner's own account with their own token, and only what differs from the server", async () => {
    const { client, sets, requests } = setup(() => ({ created: { s0: { id: "b1" } } }));
    await client.changeMailFilters(session, BLOCK);
    expect(sets()).toEqual([[
      "x:BlockedSender/set",
      {
        accountId: "acc1", create: { s0: { address: "eve@shop.test" } },
        "#destroy": { resultOf: "c-blocked-ids", name: "x:BlockedSender/get", path: "/list/*/id" },
      },
      "c-blocked",
    ]]);
    expect(requests[0]?.using).toEqual([
      "urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "urn:stalwart:jmap", "urn:ietf:params:jmap:sieve",
    ]);

    const listed = setup(() => ({}), [], [{ id: "b1", address: "eve@shop.test" }]);
    await listed.client.changeMailFilters(session, BLOCK);
    expect(listed.sets()).toEqual([]);
  });

  it("reads the folders with the rules and opens their names on the device", async () => {
    const { client, requests } = setup(() => ({}));
    expect((await client.getMailFilters(session)).folders).toEqual([{ id: "h", name: "Receipts", role: null }]);
    expect(requests).toHaveLength(1);
  });

  it("keeps a sender blocked when allowing them is refused", async () => {
    const listed = [{ id: "b1", address: "eve@shop.test" }];
    const { client, sets } = setup(() => ({ notCreated: { s0: { type: "invalidProperties" } } }), [], listed);
    await expect(client.changeMailFilters(session, { ...BLOCK, list: "allowed" })).rejects.toThrow("refused");
    expect(sets().map(([method]) => method)).toEqual(["x:SafeSender/set"]);

    const accepted = setup(([method]) => (method === "x:SafeSender/set" ? { created: { s0: { id: "s1" } } } : { destroyed: ["b1"] }), [], listed);
    await accepted.client.changeMailFilters(session, { ...BLOCK, list: "allowed" });
    expect(accepted.sets().map(([method]) => method)).toEqual(["x:SafeSender/set", "x:BlockedSender/set"]);
  });

  it("never saves over another app's active script", async () => {
    const { client, sets } = setup(() => ({}), [{ name: "phone", isActive: true }]);
    await expect(client.changeMailFilters(session, BLOCK)).rejects.toThrow(MAIL_FILTERS_OTHER_SCRIPT);
    await expect(client.changeMailFilters(session, { type: "saveRule", id: null, rule: RULE })).rejects.toThrow(MAIL_FILTERS_OTHER_SCRIPT);
    expect(sets()).toEqual([]);
  });

  it("reads the lists again and retries once when another device saved at the same moment", async () => {
    const conflict = { notCreated: { s0: { type: "forbidden" } } };
    let refusals = 1;
    const once = setup(() => (refusals-- > 0 ? conflict : { created: { s0: { id: "b1" } } }));
    await once.client.changeMailFilters(session, BLOCK);
    expect(once.sets()).toHaveLength(2);
    expect(once.requests).toHaveLength(4);

    const always = setup(() => conflict);
    await expect(always.client.changeMailFilters(session, BLOCK)).rejects.toThrow("Another device changed your filters.");
    expect(always.sets()).toHaveLength(2);
  });
});

describe("two devices saving at the same moment", () => {
  const rules = ({ rules: list }: MailFilters) => list.map(({ enabled, rule }) => ({ enabled, rule }));
  const addresses = ({ blocked, allowed }: MailFilters) => ({ blocked: blocked.map(({ address }) => address), allowed: allowed.map(({ address }) => address) });

  async function withRule() {
    const mailbox = sharedMailbox();
    const { rules: [stored] } = await mailbox.device().changeMailFilters(session, { type: "saveRule", id: null, rule: RULE });
    if (!stored) throw new Error("no rule");
    return { ...mailbox, id: stored.id };
  }

  it("keeps the first of two edits to one rule and says so to the second", async () => {
    const { id, race, read } = await withRule();
    const edit = (rule: MailRule): MailFilterChange => ({ type: "saveRule", id, rule, opened: RULE });
    await expect(race(edit({ ...RULE, markRead: true }), edit({ ...RULE, to: ["alex+orders@example.org"] }))).rejects.toThrow("changed on another device");
    expect(rules(await read())).toEqual([{ enabled: true, rule: { ...RULE, markRead: true } }]);
  });

  it("keeps both changes when they do not touch the same thing", async () => {
    const { id, race } = await withRule();
    const edited = { ...RULE, markRead: true };
    const both = await race({ type: "enableRule", id, enabled: false }, { type: "saveRule", id, rule: edited, opened: RULE });
    expect(rules(both)).toEqual([{ enabled: false, rule: edited }]);
  });

  it("keeps spam out of a rule that is added while the last other one is deleted", async () => {
    const { id, race, read } = await withRule();
    const added = { ...RULE, markRead: true };
    await race({ type: "deleteRule", id, opened: RULE }, { type: "saveRule", id: null, rule: added });
    const stored = await read();
    expect(rules(stored)).toEqual([{ enabled: true, rule: added }]);
    expect(stored.guards.map(({ index, ready }) => ({ index, ready }))).toEqual([{ index: 0, ready: true }, { index: 1, ready: true }]);
  });

  it("leaves a sender only on the list that was chosen last", async () => {
    const { race, read } = sharedMailbox();
    await race({ ...BLOCK, list: "allowed" }, BLOCK);
    expect(addresses(await read())).toEqual({ blocked: ["eve@shop.test"], allowed: [] });
    await race(BLOCK, { ...BLOCK, list: "allowed" });
    expect(addresses(await read())).toEqual({ blocked: [], allowed: ["eve@shop.test"] });
  });

  it("does not delete a rule that was changed since it was opened", async () => {
    const { device, id, read } = await withRule();
    const edited = { ...RULE, markRead: true };
    await device().changeMailFilters(session, { type: "saveRule", id, rule: edited, opened: RULE });
    await expect(device().changeMailFilters(session, { type: "deleteRule", id, opened: RULE })).rejects.toThrow("wasn't deleted");
    expect(rules(await read())).toEqual([{ enabled: true, rule: edited }]);
    expect(rules(await device().changeMailFilters(session, { type: "deleteRule", id, opened: edited }))).toEqual([]);
  });
});
