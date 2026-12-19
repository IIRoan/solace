import { describe, expect, it } from "@jest/globals";
import { QueryClient } from "@tanstack/react-query";

import {
  fetchMailMessageById,
  prefetchMailMessageBodies,
  findCachedMailMessage,
  mergeMessageIntoMailboxCaches,
  seedMailMessageCache,
} from "../../lib/mail/mail-message-query";
import { mailQueryKeys } from "../../lib/mail/mail-query-keys";
import type { JmapEmailMessage } from "../../lib/mail/types";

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
