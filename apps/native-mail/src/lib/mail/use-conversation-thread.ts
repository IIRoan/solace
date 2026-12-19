import {
  useQueries,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import {
  flattenMailboxMessagesCache,
  type MailboxMessagesCacheData,
} from "./mail-message-cache";
import {
  filterRelatedThreadMessages,
  getConversationForMessage,
  mergeConversationSourceMessages,
} from "./conversation-thread";
import { createBatchLoader } from "./batch-loader";
import type { JmapEmailMessage } from "./types";
import type { MailRuntime } from "./mail-runtime";

const MAX_PREFETCH_THREADS = 20;

function getAllCachedMailboxMessages(
  queryClient: ReturnType<typeof useQueryClient>,
): JmapEmailMessage[] {
  const lists = queryClient.getQueriesData<MailboxMessagesCacheData>({
    queryKey: QUERY_KEYS.mailMessagesAll(),
  });

  const byId = new Map<string, JmapEmailMessage>();
  for (const [, data] of lists) {
    for (const message of flattenMailboxMessagesCache(data)) {
      byId.set(message.id, message);
    }
  }
  return [...byId.values()];
}

function getCachedThreadMessages(
  queryClient: ReturnType<typeof useQueryClient>,
): JmapEmailMessage[] {
  const lists = queryClient.getQueriesData<JmapEmailMessage[]>({
    queryKey: QUERY_KEYS.mailThreadsAll(),
  });
  const byId = new Map<string, JmapEmailMessage>();
  for (const [, messages] of lists) {
    for (const message of messages ?? []) {
      byId.set(message.id, message);
    }
  }
  return [...byId.values()];
}

function combineThreadMessages(
  queries: UseQueryResult<JmapEmailMessage[]>[],
): JmapEmailMessage[] {
  const byId = new Map<string, JmapEmailMessage>();
  for (const query of queries) {
    for (const message of query.data ?? []) {
      byId.set(message.id, message);
    }
  }
  return [...byId.values()];
}

/** Prefetches thread siblings so the mailbox list can group conversations. */
export function usePrefetchThreadMessages(
  runtime: MailRuntime | undefined,
  messages: JmapEmailMessage[],
) {
  const threadIds = [
    ...new Set(
      messages.flatMap((message) => (message.threadId ? [message.threadId] : [])),
    ),
  ];

  // One Thread/get + Email/get serves every thread query that starts in the same tick.
  const loadThread = createBatchLoader<JmapEmailMessage[]>(
    // Non-null: the queries below are only enabled once runtime exists.
    (ids) => runtime!.client.getThreadsMessages(runtime!.session, ids),
    [],
  );

  return useQueries({
    queries: threadIds.map((threadId, index) => ({
      queryKey: QUERY_KEYS.mailThread(threadId),
      queryFn: () => loadThread(threadId),
      enabled: Boolean(runtime) && index < MAX_PREFETCH_THREADS,
      staleTime: 60_000,
    })),
    combine: combineThreadMessages,
  });
}

function filterMessagesToMailboxes(
  messages: JmapEmailMessage[],
  allowedMailboxIds: ReadonlySet<string>,
): JmapEmailMessage[] {
  if (allowedMailboxIds.size === 0) return [];
  return messages.filter((message) =>
    Object.keys(message.mailboxIds ?? {}).some((mailboxId) =>
      allowedMailboxIds.has(mailboxId),
    ),
  );
}

export function useConversationListExtras(
  runtime: MailRuntime | undefined,
  mailboxMessages: JmapEmailMessage[],
  companionMessages: JmapEmailMessage[],
  allowedMailboxIds: string[],
) {
  const prefetchedThreadMessages = usePrefetchThreadMessages(
    runtime,
    mailboxMessages,
  );
  const allowedMailboxIdSet = new Set(allowedMailboxIds);

  return filterRelatedThreadMessages(
    mailboxMessages,
    mergeConversationSourceMessages(
      filterMessagesToMailboxes(companionMessages, allowedMailboxIdSet),
      filterMessagesToMailboxes(
        prefetchedThreadMessages,
        allowedMailboxIdSet,
      ),
    ),
  );
}

export function useConversationThread(
  runtime: MailRuntime | undefined,
  message: JmapEmailMessage | null,
) {
  const queryClient = useQueryClient();
  const threadId = message?.threadId ?? null;

  const threadQuery = useQuery({
    queryKey: QUERY_KEYS.mailThread(threadId),
    enabled: Boolean(runtime && threadId),
    queryFn: () => {
      if (!runtime || !threadId) {
        throw new Error("Mail is not ready yet.");
      }
      return runtime.client.getThreadMessages(runtime.session, threadId);
    },
    staleTime: 60_000,
  });

  const buildConversation = (): JmapEmailMessage[] => {
    if (!message) return [];

    const threadId = message.threadId;
    const sameThread = (entry: JmapEmailMessage) =>
      entry.id === message.id ||
      Boolean(threadId && entry.threadId === threadId);

    const cached = getAllCachedMailboxMessages(queryClient).filter(sameThread);
    const cachedThreadMessages =
      getCachedThreadMessages(queryClient).filter(sameThread);
    const threadMessages = threadQuery.data ?? [];
    const merged = mergeConversationSourceMessages(
      [message],
      cached,
      cachedThreadMessages,
      threadMessages,
    );
    const conversation = getConversationForMessage(merged, message.id);

    if (conversation.length > 0) {
      return conversation;
    }

    return [message];
  };
  const conversationMessages = buildConversation();

  return {
    conversationMessages,
    isLoading: Boolean(threadId) && threadQuery.isLoading,
  };
}
