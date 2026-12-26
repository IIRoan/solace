import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useListedMailFiles, useMailFileSearch } from "@workspace/calendar-client/use-mail-files";
import {
  applyMailListFilters,
  hasDecryptedFile,
  mayHoldMailFile,
  messageHasVisibleAttachments,
  type MailListFilters,
} from "@workspace/calendar-core";
import {
  getPrimaryMailboxId,
  uniqueMessagesById,
} from "@/lib/mail/mail-helpers";
import { buildMailboxThreadRows, type MailConversation } from "@/lib/mail/conversation-thread";
import { useConversationListExtras } from "@/lib/mail/use-conversation-thread";
import { isNativeTitleIndexEnabled } from "@workspace/native-core/lib/search/title-index-store";
import { loadStoredMailDocuments } from "@/lib/search/stored-mail-documents";
import { readMailHasFile, useConversationDecryptedPreviews } from "@/lib/mail/use-conversation-decrypted-previews";
import { useMailboxMessages } from "@/lib/mail/use-mail";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import type { JmapEmailMessage } from "@/lib/mail/types";
import { useMailboxPagePrefetch } from "./use-mailbox-page-prefetch";
import { useMailReaderPrefetch } from "./use-mail-reader-prefetch";
import { zonedDayKeyInstant } from "./use-zoned-day-key";

const LIST_VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 1 };

interface MailboxThreadRowsParams {
  runtime: MailRuntime | undefined;
  mailboxId: string | null;
  searchActive: boolean;
  searchRevision: number;
  searchMessages: JmapEmailMessage[];
  searchQuery: ReturnType<typeof useMailboxMessages>;
  listFilters: MailListFilters;
  listFilterActive: boolean;
  timezone?: string;
  dayKey: string;
  refetchRuntime: () => Promise<unknown>;
}

/** Conversation rows pull replies from the opposite folder: Sent for Inbox, Inbox for Sent. */
function companionMailboxIdFor(
  mailboxes: MailRuntime["mailboxes"],
  mailboxId: string | null,
): string | null {
  const role = mailboxes
    .find((mailbox) => mailbox.id === mailboxId)
    ?.role?.toLowerCase();
  if (role === "inbox") return getPrimaryMailboxId(mailboxes, "sent");
  if (role === "sent") return getPrimaryMailboxId(mailboxes, "inbox");
  return null;
}

/** With `onlyFiles` the rows left once each encrypted mail's files are known. */
function useRowsWithFiles(
  runtime: MailRuntime | undefined,
  rows: MailConversation[],
  onlyFiles: boolean,
) {
  const queryClient = useQueryClient();
  const { files, isReading } = useListedMailFiles({
    messages: rows.flatMap((row) => row.messages),
    enabled: onlyFiles && Boolean(runtime),
    readIndex: async () => ((await isNativeTitleIndexEnabled()) ? (await loadStoredMailDocuments()).documents : []),
    readFile: async (message) => {
      if (!runtime) throw new Error("Runtime not available");
      return readMailHasFile(queryClient, runtime, message);
    },
  });
  const holdsFile = (row: MailConversation) => row.messages.some((entry) => messageHasVisibleAttachments(entry, files.get(entry.id)));
  return {
    rows: onlyFiles ? rows.filter((row) => row.messages.some((entry) => mayHoldMailFile(entry, files))) : rows,
    found: onlyFiles ? rows.filter(holdsFile).length : 0,
    files,
    isReading,
  };
}

/** Decrypted previews of the rows shown; mail still waiting to be read for files is left to that read. */
function useRowPreviews(
  runtime: MailRuntime | undefined,
  { rows, files }: Pick<ReturnType<typeof useRowsWithFiles>, "rows" | "files">,
  onlyFiles: boolean,
) {
  const { previews, attachments } = useConversationDecryptedPreviews(
    runtime,
    rows.flatMap(({ latestMessage }) => (onlyFiles && !files.has(latestMessage.id) ? [] : [latestMessage])),
  );
  const shown = Object.entries(attachments).map(([id, listed]) => [id, hasDecryptedFile(listed)] as const);
  return { previews, knownFiles: new Map([...shown, ...files]) };
}

export function useMailboxThreadRows({
  runtime,
  mailboxId,
  searchActive,
  searchRevision,
  searchMessages,
  searchQuery,
  listFilters,
  listFilterActive,
  timezone,
  dayKey,
  refetchRuntime,
}: MailboxThreadRowsParams) {
  const messagesQuery = useMailboxMessages(runtime, mailboxId);

  // Inbox and Sent are read as a pair so a thread shows both sides of the conversation.
  const companionMailboxId = companionMailboxIdFor(
    runtime?.mailboxes ?? [],
    mailboxId,
  );

  const companionMessagesQuery = useMailboxMessages(
    runtime,
    companionMailboxId && companionMailboxId !== mailboxId
      ? companionMailboxId
      : null,
  );

  // Background refetches re-read pages at old offsets, so new mail can repeat a row across a page boundary.
  const mailboxMessages = uniqueMessagesById(
    messagesQuery.data?.pages.flatMap((page) => page.messages) ?? [],
  );
  const companionMessages = companionMailboxId
    ? (companionMessagesQuery.data?.pages.flatMap((page) => page.messages) ??
      [])
    : [];

  const allowedMailboxIds = [mailboxId, companionMailboxId].filter((id): id is string => Boolean(id));

  const conversationExtras = useConversationListExtras(
    runtime,
    mailboxMessages,
    companionMessages,
    allowedMailboxIds,
  );

  const primaryMessageIds = new Set(
    [...mailboxMessages, ...searchMessages].map((message) => message.id),
  );

  const allThreadRows = buildMailboxThreadRows(mailboxMessages, conversationExtras);

  const filteredRows = listFilterActive
    ? buildMailboxThreadRows(
        applyMailListFilters(
          searchActive ? searchMessages : mailboxMessages,
          listFilters,
          { now: zonedDayKeyInstant(dayKey, timezone), timezone },
        ),
        conversationExtras,
      )
    : allThreadRows;

  // Every use of the rows sits before the next hook: the compiler drops the memo of a value it sees used across one.
  const unreadThreadCount = allThreadRows.filter((row) =>
    row.messages.some(
      (entry) =>
        primaryMessageIds.has(entry.id) && !entry.keywords?.["$seen"],
    ),
  ).length;

  const listed = useRowsWithFiles(runtime, filteredRows, listFilters.attachments);
  const { rows: threadRows, isReading } = listed;
  const { previews: decryptedPreviews, knownFiles } = useRowPreviews(runtime, listed, listFilters.attachments);

  const activeMessagesQuery = searchActive ? searchQuery : messagesQuery;
  const listId = searchActive ? `search ${searchRevision}` : mailboxId;
  const fileSearch = useMailFileSearch({
    enabled: listFilters.attachments,
    scope: String(listId),
    listed: searchActive ? searchMessages.length : mailboxMessages.length,
    found: listed.found,
    isReading,
  });
  const pagePrefetch = useMailboxPagePrefetch(
    activeMessagesQuery,
    threadRows.length,
    listId,
    fileSearch.isReading || fileSearch.isPaused,
  );
  const { onEndReached } = pagePrefetch;
  const isFilterEmpty = listFilters.attachments && threadRows.length === 0;
  const { listed: listedCount } = fileSearch;
  // An empty list keeps its height, so FlatList never asks for the page that may hold the first match.
  useEffect(() => {
    if (isFilterEmpty) onEndReached();
  }, [activeMessagesQuery.isFetching, isFilterEmpty, listedCount, onEndReached]);
  const readerPrefetch = useMailReaderPrefetch(runtime);
  const pageViewableChanged = pagePrefetch.onViewableItemsChanged;
  // FlatList throws if these pairs change after mount; both callbacks are stable.
  const viewabilityConfigCallbackPairs = [
    {
      viewabilityConfig: LIST_VIEWABILITY_CONFIG,
      onViewableItemsChanged: pageViewableChanged,
    },
    readerPrefetch,
  ];

  // Only a user pull shows the spinner; background sync refetches stay invisible.
  const [pullRefreshing, setPullRefreshing] = useState(false);
  const refetchActiveMessages = activeMessagesQuery.refetch;
  const refetchCompanionMessages = companionMessagesQuery.refetch;
  const handlePullRefresh = () => {
    setPullRefreshing(true);
    // allSettled never rejects, so the catch only backstops the spinner reset.
    void Promise.allSettled([
      refetchRuntime(),
      refetchActiveMessages(),
      refetchCompanionMessages(),
    ])
      .finally(() => setPullRefreshing(false))
      .catch(() => undefined);
  };

  return {
    mailboxMessages,
    conversationExtras,
    primaryMessageIds,
    threadRows,
    decryptedPreviews,
    knownFiles,
    fileSearch: {
      ...fileSearch,
      searchOlder: () => {
        // Asked for while still paused, the page is owed and read once the search goes on.
        onEndReached();
        fileSearch.searchOlder();
      },
    },
    hasOlderMail: activeMessagesQuery.hasNextPage,
    unreadThreadCount,
    onEndReached,
    viewabilityConfigCallbackPairs,
    fetchingNextPage: activeMessagesQuery.isFetchingNextPage,
    listPending: messagesQuery.isPending && !messagesQuery.data,
    listFailed: activeMessagesQuery.isError && !activeMessagesQuery.data,
    retryList: () => refetchActiveMessages(),
    pullRefreshing,
    handlePullRefresh,
  };
}
