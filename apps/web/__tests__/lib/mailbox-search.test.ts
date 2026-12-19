import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { mailToTitleIndexDocument, type TitleIndexDocument } from "@workspace/calendar-core";

const mockLoadLocalMailSearchDocuments =
  jest.fn<(accountId: string) => Promise<TitleIndexDocument[]>>();
const mockIndexEnabled = { current: true };
jest.mock("@/lib/search/private-index-flags", () => ({
  isPrivateContentIndexEnabled: () => mockIndexEnabled.current,
}));
jest.mock("@/lib/search/private-title-index", () => ({
  loadPrivateTitleIndex: async (accountId: string) => ({
    documents: await mockLoadLocalMailSearchDocuments(accountId),
  }),
}));
jest.mock("@/lib/e2ee-session", () => ({
  getActiveE2eeSession: () => ({ userId: "user-1" }),
}));

import { searchMailbox } from "@/lib/mail/mailbox-search";
import type { StalwartJmapClient } from "@/lib/mail/jmap-client";
import type { JmapSession } from "@/lib/mail/types";

const session = { accounts: {}, primaryAccounts: {} } as unknown as JmapSession;
const documents = [
  mailToTitleIndexDocument({
    id: "m1",
    subject: "Quarterly invoice",
    receivedAt: "2026-03-02T09:00:00Z",
    mailboxIds: { inbox: true },
  }),
  mailToTitleIndexDocument({
    id: "m2",
    subject: "Invoice reminder",
    receivedAt: "2026-03-04T09:00:00Z",
    mailboxIds: { inbox: true },
  }),
];

function createClient() {
  return {
    searchMailboxMessages: jest.fn(async (_session: JmapSession, _mailboxId: string, _query: string, _limit?: number) => ({ messages: [{ id: "server" }], total: 1 })),
    searchMailboxMessagesWithFilter: jest.fn(
      async (_session: JmapSession, _mailboxId: string, _filter: Record<string, unknown>, _limit?: number) => ({ messages: [], total: 0 }),
    ),
    getMessagesByIds: jest.fn(async (_session: JmapSession, ids: string[]) =>
      [...ids].reverse().map((id) => ({
        id,
        keywords: id === "m2" ? { $flagged: true } : {},
        mailboxIds: { inbox: true },
      })),
    ),
  };
}

describe("searchMailbox", () => {
  beforeEach(() => {
    mockLoadLocalMailSearchDocuments.mockReset();
    mockIndexEnabled.current = true;
  });

  it("searches the on-device index and fetches matches by id when the index is on", async () => {
    mockLoadLocalMailSearchDocuments.mockResolvedValue(documents);
    const client = createClient();

    const messages = await searchMailbox({
      client: client as unknown as StalwartJmapClient,
      session,
      mailboxId: "inbox",
      text: "invoice",
      filters: null,
      limit: 40,
    });

    expect(client.searchMailboxMessages).not.toHaveBeenCalled();
    expect(client.searchMailboxMessagesWithFilter).not.toHaveBeenCalled();
    expect(JSON.stringify(client.getMessagesByIds.mock.calls)).not.toContain(
      "invoice",
    );
    expect(messages.messages.map((message) => message.id)).toEqual([
      "m2",
      "m1",
    ]);
  });

  it("applies keyword conditions to the fetched messages", async () => {
    mockLoadLocalMailSearchDocuments.mockResolvedValue(documents);
    const client = createClient();

    const messages = await searchMailbox({
      client: client as unknown as StalwartJmapClient,
      session,
      mailboxId: "inbox",
      text: "",
      filters: { conditions: [{ subject: "invoice", isFlagged: true }] },
      limit: 40,
    });

    expect(client.searchMailboxMessagesWithFilter).not.toHaveBeenCalled();
    expect(messages.messages.map((message) => message.id)).toEqual(["m2"]);
  });

  it("keeps the words on the device while the index is still empty or unreadable", async () => {
    mockLoadLocalMailSearchDocuments.mockResolvedValue([]);
    const client = createClient();

    const messages = await searchMailbox({
      client: client as unknown as StalwartJmapClient,
      session,
      mailboxId: "inbox",
      text: "invoice",
      filters: null,
      limit: 40,
    });

    expect(client.searchMailboxMessages).not.toHaveBeenCalled();
    expect(client.searchMailboxMessagesWithFilter).not.toHaveBeenCalled();
    expect(messages.messages).toEqual([]);
  });

  it("drops a match that has since left the mailbox, such as one moved to Trash", async () => {
    mockLoadLocalMailSearchDocuments.mockResolvedValue(documents);
    const client = createClient();
    client.getMessagesByIds.mockResolvedValue([
      { id: "m1", keywords: {}, mailboxIds: { trash: true } },
      { id: "m2", keywords: {}, mailboxIds: { inbox: true } },
    ] as never);

    const messages = await searchMailbox({
      client: client as unknown as StalwartJmapClient,
      session,
      mailboxId: "inbox",
      text: "invoice",
      filters: null,
      limit: 40,
    });

    expect(messages.messages.map((message) => message.id)).toEqual(["m2"]);
  });

  it("asks the mail server when the index is off", async () => {
    mockIndexEnabled.current = false;
    const client = createClient();

    const messages = await searchMailbox({
      client: client as unknown as StalwartJmapClient,
      session,
      mailboxId: "inbox",
      text: "invoice",
      filters: null,
      limit: 40,
    });

    expect(client.searchMailboxMessages).toHaveBeenCalledWith(
      session,
      "inbox",
      "invoice",
      40,
    );
    expect(messages.messages.map((message) => message.id)).toEqual(["server"]);
  });

  it("runs typed operators over the index in the typed folder, never the server", async () => {
    mockLoadLocalMailSearchDocuments.mockResolvedValue([
      mailToTitleIndexDocument({ id: "a1", subject: "Invoice", receivedAt: "2026-03-02T09:00:00Z", mailboxIds: { archive: true } }),
    ]);
    const client = createClient();
    client.getMessagesByIds.mockResolvedValue([{ id: "a1", keywords: {}, mailboxIds: { archive: true } }] as never);

    const messages = await searchMailbox({
      client: client as unknown as StalwartJmapClient,
      session,
      mailboxId: "inbox",
      text: "invoice",
      filters: { conditions: [{ inMailbox: { id: "archive", name: "archive" } }, { isRead: true, negated: true }] },
      limit: 40,
    });

    expect(client.searchMailboxMessagesWithFilter).not.toHaveBeenCalled();
    expect(client.searchMailboxMessages).not.toHaveBeenCalled();
    expect(messages.messages.map((message) => message.id)).toEqual(["a1"]);
  });

  it("sends typed operators as a JMAP filter scoped to the typed folder when the index is off", async () => {
    mockIndexEnabled.current = false;
    const client = createClient();

    await searchMailbox({
      client: client as unknown as StalwartJmapClient,
      session,
      mailboxId: "inbox",
      text: "",
      filters: { conditions: [{ inMailbox: { id: "archive", name: "archive" } }, { from: "ada", negated: true }] },
      limit: 40,
    });

    expect(client.searchMailboxMessagesWithFilter).toHaveBeenCalledWith(
      session,
      "archive",
      {
        operator: "AND",
        conditions: [{ inMailbox: "archive" }, { operator: "NOT", conditions: [{ from: "ada" }] }],
      },
      40,
    );
  });
});
