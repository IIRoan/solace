import { describe, expect, it, jest } from "@jest/globals";
import { MAIL_FILTERS_OTHER_SCRIPT, type JmapSession, type MailboxNameCipher, type MailFilterChange, type MailRule } from "@workspace/calendar-core";
import { StalwartJmapClient } from "@/lib/mail/jmap-client";

type Call = [method: string, args: Record<string, unknown>, id: string];

const session: JmapSession = {
  apiUrl: "http://localhost:4001/api/mail/jmap/jmap/",
  accounts: { acc1: {} },
  primaryAccounts: { "urn:ietf:params:jmap:mail": "acc1" },
};
const BLOCK: MailFilterChange = { type: "sender", entry: "eve@shop.test", list: "blocked" };
const RULE: MailRule = { from: [], to: ["alex+receipts@example.org"], mailingList: null, moveTo: "h", markRead: false };

const cipher: MailboxNameCipher = {
  seal: async () => "enc1.sealed",
  open: async () => "Receipts",
  inspect: async () => ({ kind: "current", name: "Receipts" }),
  isCurrent: () => true,
  withAad: () => cipher,
};

/** Answers `get` calls from `held` and hands every `set` to the test. */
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
      return method.endsWith("/set") ? [method, answerSet(call) as Record<string, unknown>, id] : [method, { state: "s1", list: held[method] ?? [] }, id];
    });
    return new Response(JSON.stringify({ methodResponses }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const client = new StalwartJmapClient({
    baseUrl: "http://localhost:4001/api/mail/jmap", accessToken: "synthetic", fetcher,
    getMailboxNameCipher: async () => cipher,
  });
  return { client, held, sets: () => requests.flatMap(({ methodCalls }) => methodCalls.filter(([method]) => method.endsWith("/set"))), requests };
}

describe("sender lists and rules over JMAP", () => {
  it("changes the owner's own account with their own token, and only what differs from the server", async () => {
    const { client, sets, requests } = setup(() => ({ created: { s0: { id: "b1" } } }));
    await client.changeMailFilters(session, BLOCK);
    expect(sets()).toEqual([["x:BlockedSender/set", { accountId: "acc1", create: { s0: { address: "eve@shop.test" } } }, "c-blocked"]]);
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
