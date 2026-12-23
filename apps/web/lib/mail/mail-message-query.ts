import type { QueryClient } from "@tanstack/react-query";
import type { JmapEmailMessage, JmapSession } from "@/lib/mail/types";
import type { StalwartJmapClient } from "@/lib/mail/jmap-client";
import {
  mergeMailMessage,
  mergeMailMessagePreservingKeywords,
  messageHasLoadedBody,
  sortMessagesNewestFirst,
} from "@workspace/calendar-core";
import {
  mailQueryKeys,
  type MailMailboxMessagesCache,
} from "@/lib/mail/mail-query-keys";

function mailboxIdFromMessagesQueryKey(
  queryKey: readonly unknown[],
): string | null {
  const mailboxId = queryKey[2];
  return typeof mailboxId === "string" && mailboxId.length > 0
    ? mailboxId
    : null;
}

function mailboxIdsForMessage(message: JmapEmailMessage): Set<string> {
  return new Set(
    Object.entries(message.mailboxIds ?? {})
      .filter(([, included]) => included)
      .map(([mailboxId]) => mailboxId),
  );
}

export function findCachedMailMessage(
  queryClient: QueryClient,
  messageId: string,
): JmapEmailMessage | undefined {
  const direct = queryClient.getQueryData<JmapEmailMessage>(
    mailQueryKeys.message(messageId),
  );
  if (direct) {
    return direct;
  }

  const mailboxLists = queryClient.getQueriesData<MailMailboxMessagesCache>({
    queryKey: mailQueryKeys.messages(),
  });

  for (const [, data] of mailboxLists) {
    const found = data?.messages.find((message) => message.id === messageId);
    if (found) {
      return found;
    }
  }

  return undefined;
}

export function seedMailMessageCache(
  queryClient: QueryClient,
  mailboxId: string,
  messages: JmapEmailMessage[],
  total: number,
): void {
  queryClient.setQueryData<MailMailboxMessagesCache>(
    mailQueryKeys.mailboxMessages(mailboxId),
    { messages, total },
  );

  for (const message of messages) {
    const existing = queryClient.getQueryData<JmapEmailMessage>(
      mailQueryKeys.message(message.id),
    );
    queryClient.setQueryData(
      mailQueryKeys.message(message.id),
      existing ? mergeMailMessage(existing, message) : message,
    );
  }
}

export function mergeMessageIntoMailboxCaches(
  queryClient: QueryClient,
  message: JmapEmailMessage,
): void {
  const existing = findCachedMailMessage(queryClient, message.id);
  const merged = existing ? mergeMailMessage(existing, message) : message;
  queryClient.setQueryData(mailQueryKeys.message(message.id), merged);

  const belongingIds = mailboxIdsForMessage(merged);
  const mailboxLists = queryClient.getQueriesData<MailMailboxMessagesCache>({
    queryKey: mailQueryKeys.messages(),
  });

  for (const [key, data] of mailboxLists) {
    if (!data) continue;
    const mailboxId = mailboxIdFromMessagesQueryKey(key);
    const alreadyPresent = data.messages.some((entry) => entry.id === merged.id);
    const belongsHere = Boolean(mailboxId && belongingIds.has(mailboxId));
    // The server may not have said how many there are, which 0 beside loaded mail means.
    const isTotalUnknown = data.total === 0 && data.messages.length > 0;
    const totalAfter = (change: number) => (isTotalUnknown ? 0 : Math.max(0, data.total + change));
    const loadedTo = data.loadedTo ?? data.messages.at(-1)?.receivedAt;

    if (alreadyPresent && merged.mailboxIds && !belongsHere) {
      queryClient.setQueryData<MailMailboxMessagesCache>(key, {
        messages: data.messages.filter((entry) => entry.id !== merged.id),
        total: totalAfter(-1),
        loadedTo,
      });
      continue;
    }

    if (alreadyPresent) {
      queryClient.setQueryData(key, {
        ...data,
        messages: data.messages.map((entry) =>
          entry.id === merged.id ? mergeMailMessage(entry, merged) : entry,
        ),
      });
      continue;
    }

    if (!belongsHere) continue;
    // Listing mail older than the pages loaded so far would shift where the next page starts, so that page brings it.
    if (data.messages.length < data.total && loadedTo !== undefined && (merged.receivedAt ?? "") < loadedTo) continue;

    queryClient.setQueryData(key, {
      ...data,
      messages: sortMessagesNewestFirst([...data.messages, merged]),
      total: totalAfter(1),
    });
  }
}

const bodyBatches = new WeakMap<JmapSession, {
  ids: Set<string>;
  messages: Promise<Map<string, JmapEmailMessage>>;
}>();

// Thread previews and neighbour queries start together but keep separate TanStack cache entries.
async function loadBody(client: Pick<StalwartJmapClient, "getMessagesByIds">, session: JmapSession, messageId: string) {
  let batch = bodyBatches.get(session);
  if (!batch) {
    const ids = new Set<string>();
    const messages = Promise.resolve().then(async () => {
      bodyBatches.delete(session);
      const rows = await client.getMessagesByIds(session, [...ids], { includeBodies: true });
      return new Map(rows.map((message) => [message.id, message]));
    });
    batch = { ids, messages };
    bodyBatches.set(session, batch);
  }
  batch.ids.add(messageId);
  return (await batch.messages).get(messageId);
}

export async function fetchMailMessageById(
  queryClient: QueryClient,
  input: {
    client: Pick<StalwartJmapClient, "getMessagesByIds">;
    session: JmapSession;
    messageId: string;
    requireBody?: boolean;
  },
): Promise<JmapEmailMessage> {
  const requireBody = input.requireBody ?? true;
  const cached = findCachedMailMessage(queryClient, input.messageId);
  if (cached && (!requireBody || messageHasLoadedBody(cached))) {
    return cached;
  }

  return queryClient.fetchQuery({
    queryKey: mailQueryKeys.messageWithBody(input.messageId, requireBody),
    queryFn: async () => {
      const message = requireBody
        ? await loadBody(input.client, input.session, input.messageId)
        : (await input.client.getMessagesByIds(
            input.session,
            [input.messageId],
            { includeBodies: requireBody },
          ))[0];
      if (!message) {
        throw new Error("Message not found");
      }
      const existing = findCachedMailMessage(queryClient, input.messageId);
      const merged = existing
        ? mergeMailMessagePreservingKeywords(existing, message)
        : message;
      queryClient.setQueryData(mailQueryKeys.message(input.messageId), merged);
      return merged;
    },
    staleTime: 60_000,
  });
}

export async function prefetchMailMessageBodies(
  queryClient: QueryClient,
  input: {
    client: Pick<StalwartJmapClient, "getMessagesByIds">;
    session: JmapSession;
    messageIds: string[];
  },
): Promise<void> {
  const idsToFetch = [...new Set(input.messageIds)].filter((messageId) => {
    const cached = findCachedMailMessage(queryClient, messageId);
    return !cached || !messageHasLoadedBody(cached);
  });

  if (idsToFetch.length === 0) {
    return;
  }

  await Promise.all(
    idsToFetch.map((messageId) =>
      fetchMailMessageById(queryClient, {
        ...input,
        messageId,
        requireBody: true,
      }).then((message) => {
        mergeMessageIntoMailboxCaches(queryClient, message);
      }),
    ),
  );
}
