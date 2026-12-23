import { describe, expect, it } from "@jest/globals";
import { QueryClient } from "@tanstack/react-query";

import {
  fetchMailMessageById,
  prefetchMailMessageBodies,
  findCachedMailMessage,
  mergeMessageIntoMailboxCaches,
  seedMailMessageCache,
} from "@/lib/mail/mail-message-query";
import { mailQueryKeys } from "@/lib/mail/mail-query-keys";
import type { JmapEmailMessage } from "@/lib/mail/types";

function message(
  overrides: Partial<JmapEmailMessage> & Pick<JmapEmailMessage, "id">,
): JmapEmailMessage {
  return {
    subject: overrides.subject ?? "Subject",
    ...overrides,
  };
}

describe("mail message query cache", () => {
  it("batches missing bodies and preserves locally edited keywords", async () => {
    const queryClient = new QueryClient();
    const calls: string[][] = [];
    queryClient.setQueryData(mailQueryKeys.message("a"), message({ id: "a", keywords: { $seen: true } }));
    await prefetchMailMessageBodies(queryClient, {
      client: {
        getMessagesByIds: async (_: unknown, ids: string[]) => {
          calls.push(ids);
          return ids.map((id) => message({ id, keywords: {}, bodyValues: {} }));
        },
      },
      session: { apiUrl: "http://localhost", accounts: {}, primaryAccounts: {} },
      messageIds: ["a", "b"],
    });
    expect(calls).toEqual([["a", "b"]]);
    expect(findCachedMailMessage(queryClient, "a")?.keywords).toEqual({ $seen: true });
    expect(findCachedMailMessage(queryClient, "b")?.bodyValues).toEqual({});
  });

  it("finds a message from mailbox list cache", () => {
    const queryClient = new QueryClient();
    seedMailMessageCache(
      queryClient,
      "mb-inbox",
      [message({ id: "message-1" })],
      1,
    );

    expect(findCachedMailMessage(queryClient, "message-1")?.id).toBe(
      "message-1",
    );
    expect(findCachedMailMessage(queryClient, "missing")).toBeUndefined();
  });

  it("finds a message from the direct message cache", () => {
    const queryClient = new QueryClient();
    const cached = message({ id: "message-2" });
    queryClient.setQueryData(mailQueryKeys.message("message-2"), cached);

    expect(findCachedMailMessage(queryClient, "message-2")).toEqual(cached);
  });

  it("updates an existing mailbox-cache row without appending foreign mail", () => {
    const queryClient = new QueryClient();
    seedMailMessageCache(
      queryClient,
      "mb-inbox",
      [message({ id: "message-1", mailboxIds: { "mb-inbox": true } })],
      1,
    );

    mergeMessageIntoMailboxCaches(
      queryClient,
      message({
        id: "message-1",
        subject: "Updated",
        mailboxIds: { "mb-inbox": true },
      }),
    );

    const mailboxCache = queryClient.getQueryData<{
      messages: JmapEmailMessage[];
    }>(mailQueryKeys.mailboxMessages("mb-inbox"));

    expect(mailboxCache?.messages.map((entry) => entry.id)).toEqual([
      "message-1",
    ]);
    expect(mailboxCache?.messages[0]?.subject).toBe("Updated");
  });

  it("takes mail out of a held list once it is in no folder, and puts it back in its place by date", () => {
    const queryClient = new QueryClient();
    const at = (id: string, minute: number) =>
      message({ id, mailboxIds: { inbox: true }, receivedAt: `2026-12-01T10:0${minute}:00.000Z` });
    const held = () =>
      queryClient.getQueryData<{ messages: JmapEmailMessage[]; total: number }>(mailQueryKeys.mailboxMessages("inbox"));
    seedMailMessageCache(queryClient, "inbox", [at("new", 3), at("middle", 2), at("old", 1)], 3);

    mergeMessageIntoMailboxCaches(queryClient, { ...at("middle", 2), mailboxIds: {} });
    expect(held()).toMatchObject({ messages: [{ id: "new" }, { id: "old" }], total: 2 });
    mergeMessageIntoMailboxCaches(queryClient, at("middle", 2));
    expect(held()).toMatchObject({ messages: [{ id: "new" }, { id: "middle" }, { id: "old" }], total: 3 });
  });

  it("lists every loaded message again after all of them left, and leaves older ones to their page", () => {
    const queryClient = new QueryClient();
    const at = (id: string, minute: number, folder = "inbox") =>
      message({ id, mailboxIds: { [folder]: true }, receivedAt: `2026-12-01T10:0${minute}:00.000Z` });
    const held = () => {
      const data = queryClient.getQueryData<{ messages: JmapEmailMessage[]; total: number }>(mailQueryKeys.mailboxMessages("inbox"));
      return [data?.messages.map(({ id }) => id), data?.total];
    };
    seedMailMessageCache(queryClient, "inbox", [at("new", 3), at("old", 2)], 40);
    for (const entry of [at("new", 3, "work"), at("old", 2, "work")]) mergeMessageIntoMailboxCaches(queryClient, entry);
    expect(held()).toEqual([[], 38]);
    for (const entry of [at("old", 2), at("new", 3)]) mergeMessageIntoMailboxCaches(queryClient, entry);
    expect(held()).toEqual([["new", "old"], 40]);

    // Reading or starring mail from a later page, found by search, says nothing new about the folder.
    mergeMessageIntoMailboxCaches(queryClient, at("older", 1));
    mergeMessageIntoMailboxCaches(queryClient, at("older", 1));
    expect(held()).toEqual([["new", "old"], 40]);
  });

  it("keeps an unknown total unknown", () => {
    const queryClient = new QueryClient();
    const at = (id: string, folder = "inbox") => message({ id, mailboxIds: { [folder]: true } });
    seedMailMessageCache(queryClient, "inbox", [at("a"), at("b")], 0);
    mergeMessageIntoMailboxCaches(queryClient, at("a", "work"));
    mergeMessageIntoMailboxCaches(queryClient, at("a"));
    expect(queryClient.getQueryData(mailQueryKeys.mailboxMessages("inbox"))).toMatchObject({ messages: [{}, {}], total: 0 });
  });

  it("does not insert sent mail into the inbox mailbox cache", () => {
    const queryClient = new QueryClient();
    seedMailMessageCache(
      queryClient,
      "mb-inbox",
      [message({ id: "inbox-1", mailboxIds: { "mb-inbox": true } })],
      1,
    );
    seedMailMessageCache(queryClient, "mb-sent", [], 0);

    mergeMessageIntoMailboxCaches(
      queryClient,
      message({
        id: "sent-1",
        subject: "Sent reply",
        mailboxIds: { "mb-sent": true },
      }),
    );

    const inboxCache = queryClient.getQueryData<{
      messages: JmapEmailMessage[];
    }>(mailQueryKeys.mailboxMessages("mb-inbox"));
    const sentCache = queryClient.getQueryData<{
      messages: JmapEmailMessage[];
    }>(mailQueryKeys.mailboxMessages("mb-sent"));

    expect(inboxCache?.messages.map((entry) => entry.id)).toEqual(["inbox-1"]);
    expect(sentCache?.messages.map((entry) => entry.id)).toEqual(["sent-1"]);
    expect(findCachedMailMessage(queryClient, "sent-1")?.subject).toBe(
      "Sent reply",
    );
  });

  it("fetches by id through TanStack Query when cache is empty", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const fetched = message({ id: "message-3", subject: "Remote" });
    let fetchCount = 0;

    const result = await fetchMailMessageById(queryClient, {
      client: {
        getMessagesByIds: async () => {
          fetchCount += 1;
          return [fetched];
        },
      } as never,
      session: {} as never,
      messageId: "message-3",
    });

    expect(result).toEqual(fetched);
    expect(queryClient.getQueryData(mailQueryKeys.message("message-3"))).toEqual(
      fetched,
    );
    expect(fetchCount).toBe(1);
  });

  it("reuses cached message data without refetching", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const cached = message({
      id: "message-4",
      textBody: [{ partId: "text", type: "text/plain" }],
      bodyValues: { text: { value: "Cached body" } },
    });
    queryClient.setQueryData(mailQueryKeys.message("message-4"), cached);

    let fetchCount = 0;
    const result = await fetchMailMessageById(queryClient, {
      client: {
        getMessagesByIds: async () => {
          fetchCount += 1;
          return [message({ id: "message-4", subject: "Remote" })];
        },
      } as never,
      session: {} as never,
      messageId: "message-4",
    });

    expect(result).toEqual(cached);
    expect(fetchCount).toBe(0);
  });

  it("refetches preview-only cached rows when a full body is required", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    seedMailMessageCache(
      queryClient,
      "mb-inbox",
      [message({ id: "message-5", preview: "Snippet" })],
      1,
    );

    const fetched = message({
      id: "message-5",
      textBody: [{ partId: "text", type: "text/plain" }],
      bodyValues: { text: { value: "Full body" } },
    });
    let fetchCount = 0;

    const result = await fetchMailMessageById(queryClient, {
      client: {
        getMessagesByIds: async () => {
          fetchCount += 1;
          return [fetched];
        },
      } as never,
      session: {} as never,
      messageId: "message-5",
      requireBody: true,
    });

    expect(result.bodyValues?.text?.value).toBe("Full body");
    expect(fetchCount).toBe(1);
  });
});
