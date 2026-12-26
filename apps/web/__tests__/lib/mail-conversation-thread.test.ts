import { describe, expect, it } from "@jest/globals";

import {
  buildMailConversations,
  buildMailboxThreadRows,
  getConversationForMessage,
} from "@workspace/calendar-core";
import type { JmapEmailMessage } from "@/lib/mail/types";

function createMessage(
  id: string,
  input: Partial<JmapEmailMessage> = {},
): JmapEmailMessage {
  return {
    id,
    subject: input.subject ?? id,
    receivedAt: input.receivedAt ?? "2026-05-19T10:00:00.000Z",
    from: input.from ?? [{ email: `${id}@example.com` }],
    to: input.to ?? [{ email: "team@example.com" }],
    ...input,
  };
}

describe("mail conversation threading", () => {
  it("groups replies together through message-id references", () => {
    const messages = [
      createMessage("root", {
        messageId: ["<root@example.com>"],
        receivedAt: "2026-05-19T10:00:00.000Z",
      }),
      createMessage("reply-1", {
        messageId: ["<reply-1@example.com>"],
        inReplyTo: ["<root@example.com>"],
        references: ["<root@example.com>"],
        receivedAt: "2026-05-19T11:00:00.000Z",
      }),
      createMessage("reply-2", {
        messageId: ["<reply-2@example.com>"],
        inReplyTo: ["<reply-1@example.com>"],
        references: ["<root@example.com>", "<reply-1@example.com>"],
        receivedAt: "2026-05-19T12:00:00.000Z",
      }),
    ];

    const conversations = buildMailConversations(messages);

    expect(conversations).toHaveLength(1);
    expect(conversations[0]?.messageIds).toEqual(["root", "reply-1", "reply-2"]);
    expect(getConversationForMessage(messages, "reply-2").map((m) => m.id)).toEqual(
      ["root", "reply-1", "reply-2"],
    );
  });

  it("keeps mail of different server threads apart, whatever its own headers name", () => {
    const statement = createMessage("statement", { threadId: "bank", messageId: ["<one@bank.example>"] });
    for (const input of [{ references: ["<one@bank.example>"] }, { messageId: ["<one@bank.example>"] }]) {
      const other = createMessage("other", { threadId: "other", ...input });
      expect(buildMailboxThreadRows([other, statement]).map((row) => row.messageIds)).toEqual([["other"], ["statement"]]);
    }
  });

  it("keeps a reply being written out of its conversation and on its own in Drafts", () => {
    const received = createMessage("received", { threadId: "t", messageId: ["root@example.com"], mailboxIds: { inbox: true } });
    const draft = (id: string) =>
      createMessage(id, { threadId: "t", inReplyTo: ["root@example.com"], references: ["root@example.com"], keywords: { $draft: true, $seen: true } });
    const drafts = [draft("d1"), draft("d2")];

    expect(getConversationForMessage([received, ...drafts], "received").map((m) => m.id)).toEqual(["received"]);
    expect(buildMailboxThreadRows([received], drafts).map((row) => row.messageIds)).toEqual([["received"]]);
    expect(buildMailboxThreadRows(drafts, [received]).map((row) => [row.id, row.messageIds])).toEqual([["d1", ["d1"]], ["d2", ["d2"]]]);
  });

  it("falls back to threadId when reply headers are missing", () => {
    const messages = [
      createMessage("first", {
        threadId: "thread-1",
        receivedAt: "2026-05-19T10:00:00.000Z",
      }),
      createMessage("second", {
        threadId: "thread-1",
        receivedAt: "2026-05-19T11:00:00.000Z",
      }),
      createMessage("other", {
        threadId: "thread-2",
        receivedAt: "2026-05-19T12:00:00.000Z",
      }),
    ];

    const conversations = buildMailConversations(messages);

    expect(conversations).toHaveLength(2);
    expect(getConversationForMessage(messages, "second").map((m) => m.id)).toEqual(
      ["first", "second"],
    );
  });

  it("groups a long chain of linked conversations without exhausting the call stack", () => {
    const messages = Array.from({ length: 20_000 }, (_, i) => ({
      id: `message-${i}`,
      messageId: [`header-${i}`],
    }));
    const links = messages.slice(1).map((_, i) => ({
      id: `link-${i}`,
      references: [`header-${i}`, `header-${i + 1}`],
    }));
    const conversations = buildMailConversations([...messages, ...links]);
    expect(conversations).toHaveLength(1);
    expect(conversations[0]?.messages).toHaveLength(messages.length + links.length);
  });

  it("preserves relevance order for search results instead of sorting by date", () => {
    const messages = [
      createMessage("exact", {
        subject: "hi me!",
        receivedAt: "2026-05-14T10:00:00.000Z",
      }),
      createMessage("newest", {
        subject: "thinking about u",
        receivedAt: "2026-06-29T10:00:00.000Z",
      }),
    ];

    const byDate = buildMailConversations(messages).map(
      (conversation) => conversation.latestMessage.id,
    );
    const byRelevance = buildMailConversations(messages, {
      preserveMessageOrder: true,
    }).map((conversation) => conversation.latestMessage.id);

    expect(byDate).toEqual(["newest", "exact"]);
    expect(byRelevance).toEqual(["exact", "newest"]);
  });

  it("keeps unrelated sent mail out of inbox thread rows", () => {
    const inbox = [
      createMessage("inbound", {
        threadId: "thread-inbound",
        mailboxIds: { inbox: true },
        receivedAt: "2026-05-19T10:00:00.000Z",
      }),
    ];
    const sent = [
      createMessage("sent-unrelated", {
        threadId: "thread-sent",
        mailboxIds: { sent: true },
        from: [{ email: "me@example.com" }],
        receivedAt: "2026-05-19T12:00:00.000Z",
      }),
      createMessage("sent-reply", {
        threadId: "thread-inbound",
        mailboxIds: { sent: true },
        from: [{ email: "me@example.com" }],
        receivedAt: "2026-05-19T11:00:00.000Z",
      }),
    ];

    const rows = buildMailboxThreadRows(inbox, sent);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.latestMessage.id).toBe("inbound");
    expect(rows[0]?.messageIds).toEqual(["inbound", "sent-reply"]);
  });

  it("does not attach unrelated sent mail when opening a conversation", () => {
    const messages = [
      createMessage("inbound", {
        threadId: "thread-inbound",
        receivedAt: "2026-05-19T10:00:00.000Z",
      }),
      createMessage("sent-unrelated", {
        threadId: "thread-sent",
        from: [{ email: "me@example.com" }],
        receivedAt: "2026-05-19T12:00:00.000Z",
      }),
      createMessage("sent-reply", {
        threadId: "thread-inbound",
        from: [{ email: "me@example.com" }],
        receivedAt: "2026-05-19T11:00:00.000Z",
      }),
    ];

    expect(getConversationForMessage(messages, "inbound").map((m) => m.id)).toEqual(
      ["inbound", "sent-reply"],
    );
  });
});
