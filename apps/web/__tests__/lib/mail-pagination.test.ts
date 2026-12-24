import { describe, expect, it, jest, beforeEach } from "@jest/globals";
import { StalwartJmapClient } from "@/lib/mail/jmap-client";
import { appendMailboxMessages } from "@workspace/calendar-core";
import { MAILBOX_MESSAGES_PAGE_SIZE } from "@/lib/mail/mail-pagination";
import type { JmapSession } from "@/lib/mail/types";

const mockSession: JmapSession = {
  apiUrl: "https://mail.example.com/jmap/",
  downloadUrl: undefined,
  uploadUrl: undefined,
  eventSourceUrl: undefined,
  accounts: { acc1: {} as never },
  primaryAccounts: { "urn:ietf:params:jmap:mail": "acc1" },
};

function makeMessage(id: string) {
  return {
    id,
    receivedAt: new Date().toISOString(),
    keywords: {},
    mailboxIds: {},
  };
}

function makeOkResponse(ids: string[], total: number, messages: object[]) {
  return {
    ok: true,
    json: async () => ({
      methodResponses: [
        ["Email/query", { ids, total }, "q1"],
        ["Email/get", { list: messages }, "g1"],
      ],
    }),
  } as unknown as Response;
}

describe("StalwartJmapClient.getMailboxMessages pagination", () => {
  let fetchMock: jest.MockedFunction<
    (input: string, init?: RequestInit) => Promise<Response>
  >;
  let client: StalwartJmapClient;

  beforeEach(() => {
    fetchMock = jest.fn() as jest.MockedFunction<
      (input: string, init?: RequestInit) => Promise<Response>
    >;
    client = new StalwartJmapClient({
      baseUrl: "https://mail.example.com",
      accessToken: "mail-access-token",
      fetcher: fetchMock as never,
    });
  });

  it("defaults to limit=25 and position=0", async () => {
    fetchMock.mockResolvedValue(makeOkResponse(["m1"], 5, [makeMessage("m1")]));

    await client.getMailboxMessages(mockSession, "mailbox1");

    const body = JSON.parse(
      (fetchMock.mock.calls[0] as [string, RequestInit])[1]!.body as string,
    );
    const queryParams = body.methodCalls[0][1];
    expect(queryParams.limit).toBe(25);
    expect(queryParams.position).toBe(0);
  });

  it("sends custom limit and position options", async () => {
    fetchMock.mockResolvedValue(makeOkResponse([], 50, []));

    await client.getMailboxMessages(mockSession, "mailbox1", {
      limit: 10,
      position: 40,
    });

    const body = JSON.parse(
      (fetchMock.mock.calls[0] as [string, RequestInit])[1]!.body as string,
    );
    const queryParams = body.methodCalls[0][1];
    expect(queryParams.limit).toBe(10);
    expect(queryParams.position).toBe(40);
  });

  it("returns messages array from JMAP Email/get response", async () => {
    const msg = makeMessage("m1");
    fetchMock.mockResolvedValue(makeOkResponse(["m1"], 1, [msg]));

    const result = await client.getMailboxMessages(mockSession, "mailbox1");
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]!.id).toBe("m1");
  });

  it("returns total count from JMAP Email/query response", async () => {
    fetchMock.mockResolvedValue(
      makeOkResponse(["m1", "m2"], 99, [makeMessage("m1"), makeMessage("m2")]),
    );

    const result = await client.getMailboxMessages(mockSession, "mailbox1");
    expect(result.total).toBe(99);
  });

  it.each([
    ["the first page of a longer folder", 0, 2, 3, true],
    ["a first page that holds everything", 0, 2, 2, false],
    ["the last page", 40, 2, 42, false],
    ["a page behind the last message", 42, 0, 42, false],
  ])("asks the server how much there is, so it knows whether more follows %s", async (_page, position, size, total, hasMore) => {
    const ids = Array.from({ length: size }, (_, index) => `m${index}`);
    fetchMock.mockResolvedValue(makeOkResponse(ids, total, ids.map(makeMessage)));
    const result = await client.getMailboxMessages(mockSession, "mailbox1", { position });
    expect(result.hasMore).toBe(hasMore);
    expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain('"calculateTotal":true');
  });

  it("reads the next page behind the last loaded message, or the one before it when that left the folder", async () => {
    const asked: Record<string, unknown>[] = [];
    fetchMock.mockImplementation(async (_url, init) => {
      const [[, query]] = JSON.parse(String(init?.body)).methodCalls;
      asked.push(query);
      if (query.anchor?.startsWith("gone")) {
        return { ok: true, json: async () => ({ methodResponses: [
          ["error", { type: "anchorNotFound" }, "q1"],
          ["error", { type: "invalidResultReference" }, "g1"],
        ] }) } as unknown as Response;
      }
      return { ok: true, json: async () => ({ methodResponses: [
        ["Email/query", { ids: ["next"], position: 25, total: 26 }, "q1"],
        ["Email/get", { list: [makeMessage("next")] }, "g1"],
      ] }) } as unknown as Response;
    });
    const page = await client.getMailboxMessagesAfter(mockSession, "mailbox1", [{ id: "kept" }, { id: "gone" }], 25);
    expect(page).toMatchObject({ messages: [{ id: "next" }], hasMore: false });
    expect(asked.map(({ anchor, anchorOffset, position, limit }) => ({ anchor, anchorOffset, position, limit }))).toEqual([
      { anchor: "gone", anchorOffset: 1, position: undefined, limit: 25 },
      { anchor: "kept", anchorOffset: 1, position: undefined, limit: 25 },
    ]);

    asked.length = 0;
    const emptiedElsewhere = Array.from({ length: 200 }, (_, index) => ({ id: `gone-${index}` }));
    await client.getMailboxMessagesAfter(mockSession, "mailbox1", emptiedElsewhere, 25);
    expect(asked.at(-1)).toMatchObject({ position: 0 });
    expect(asked.length).toBeLessThan(10);
  });

  it("reads the first page again once nothing that was loaded is left", async () => {
    fetchMock.mockResolvedValue(makeOkResponse(["m1"], 9, [makeMessage("m1")]));
    await expect(client.getMailboxMessagesAfter(mockSession, "mailbox1", [], 25)).resolves.toMatchObject({ hasMore: true });
    const [[, query]] = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).methodCalls;
    expect(query).toMatchObject({ position: 0, limit: 25 });
    expect(query).not.toHaveProperty("anchor");
  });

  it("returns total=0 and empty messages when mailbox is empty", async () => {
    fetchMock.mockResolvedValue(makeOkResponse([], 0, []));

    const result = await client.getMailboxMessages(mockSession, "mailbox1");
    expect(result.messages).toHaveLength(0);
    expect(result.total).toBe(0);
  });

  it("sorts Email/query before Email/get in the method calls", async () => {
    fetchMock.mockResolvedValue(makeOkResponse([], 0, []));

    await client.getMailboxMessages(mockSession, "mailbox1");

    const body = JSON.parse(
      (fetchMock.mock.calls[0] as [string, RequestInit])[1]!.body as string,
    );
    expect(body.methodCalls[0][0]).toBe("Email/query");
    expect(body.methodCalls[1][0]).toBe("Email/get");
  });

  it("requests preview-only Email/get properties for mailbox lists", async () => {
    fetchMock.mockResolvedValue(makeOkResponse([], 0, []));

    await client.getMailboxMessages(mockSession, "mailbox1");

    const body = JSON.parse(
      (fetchMock.mock.calls[0] as [string, RequestInit])[1]!.body as string,
    );
    const getParams = body.methodCalls[1][1];
    expect(getParams.properties).toEqual(
      expect.arrayContaining(["preview", "hasAttachment", "header:Content-Type:asText"]),
    );
    expect(getParams.properties).not.toContain("bodyStructure");
    expect(getParams.properties).not.toContain("bodyValues");
    expect(getParams.fetchTextBodyValues).toBeUndefined();
    expect(getParams.fetchHTMLBodyValues).toBeUndefined();
  });

  it("filters by the provided mailboxId", async () => {
    fetchMock.mockResolvedValue(makeOkResponse([], 0, []));

    await client.getMailboxMessages(mockSession, "specific-mailbox-id");

    const body = JSON.parse(
      (fetchMock.mock.calls[0] as [string, RequestInit])[1]!.body as string,
    );
    expect(body.methodCalls[0][1].filter.inMailbox).toBe("specific-mailbox-id");
  });
});

describe("StalwartJmapClient.getMessagesByIds", () => {
  let fetchMock: jest.MockedFunction<
    (input: string, init?: RequestInit) => Promise<Response>
  >;
  let client: StalwartJmapClient;

  beforeEach(() => {
    fetchMock = jest.fn() as jest.MockedFunction<
      (input: string, init?: RequestInit) => Promise<Response>
    >;
    client = new StalwartJmapClient({
      baseUrl: "https://mail.example.com",
      accessToken: "mail-access-token",
      fetcher: fetchMock as never,
    });
  });

  it("fetches full bodies when includeBodies is true", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        methodResponses: [["Email/get", { list: [makeMessage("m1")] }, "c1"]],
      }),
    } as unknown as Response);

    await client.getMessagesByIds(mockSession, ["m1"], { includeBodies: true });

    const body = JSON.parse(
      (fetchMock.mock.calls[0] as [string, RequestInit])[1]!.body as string,
    );
    const getParams = body.methodCalls[0][1];
    expect(getParams.properties).toContain("bodyStructure");
    expect(getParams.fetchTextBodyValues).toBe(true);
    expect(getParams.fetchHTMLBodyValues).toBe(true);
  });

  it("skips body fetch flags for preview-only reads", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        methodResponses: [["Email/get", { list: [makeMessage("m1")] }, "c1"]],
      }),
    } as unknown as Response);

    await client.getMessagesByIds(mockSession, ["m1"], { includeBodies: false });

    const body = JSON.parse(
      (fetchMock.mock.calls[0] as [string, RequestInit])[1]!.body as string,
    );
    const getParams = body.methodCalls[0][1];
    expect(getParams.properties).toContain("preview");
    expect(getParams.properties).not.toContain("bodyStructure");
    expect(getParams.properties).not.toContain("bodyValues");
    expect(getParams.fetchTextBodyValues).toBeUndefined();
  });
});

describe("mail pagination helpers", () => {
  it("deduplicates appended mailbox pages", () => {
    const merged = appendMailboxMessages(
      [{ id: "a" }, { id: "b" }],
      [{ id: "b" }, { id: "c" }],
    );
    expect(merged.map((message) => message.id)).toEqual(["c"]);
  });

  it("exports the mailbox page size used by the web client", () => {
    expect(MAILBOX_MESSAGES_PAGE_SIZE).toBe(25);
  });
});
