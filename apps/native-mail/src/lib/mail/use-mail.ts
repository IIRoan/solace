import { useState } from "react";
import {
  useMutation,
  useQuery,
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import * as WebBrowser from "expo-web-browser";
import { cancelMailMessageReads } from "@workspace/calendar-client/mail-query-coordination";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { useE2ee } from "@workspace/native-core/providers/E2eeProvider";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import {
  captureSessionDataScope,
  isSessionDataScopeCurrent,
} from "@workspace/native-core/lib/session-data-lifecycle";
import { mailApiService } from "@workspace/native-core/lib/api";
import { bootstrapMailboxForAccount } from "./account-bootstrap";
import {
  buildMailRuntime,
  refreshMailRuntimePolicy,
  type MailRuntime,
} from "./mail-runtime";
import {
  getMailUnsubscribe,
  getSimpleLoginForward,
  MAIL_UNSUBSCRIBED_KEYWORD,
  assertMailSendCurrent,
  capIdentitiesForPicker,
  findMailSender,
  completeMailSendAttempt,
  getCurrentMailComposeDraftId,
  unsubscribeAddress,
  resolveMailboxMessagesPageSize,
  resolveMailCommandFrom,
  shouldEncryptOutgoingMail,
  SIMPLELOGIN_DONE_KEYWORD,
  type JmapAttachmentInput,
  type JmapPgpMimeCiphertext,
  type MailSendHold,
  type MailSendRecovery,
  type MailListFilters,
  type MailMailboxRestore,
  type MailSearchFieldValues,
  type MailUnsubscribeTarget,
  type SentJmapMessage,
  type SimpleLoginActionMode,
} from "@workspace/calendar-core";
import { getPrimaryMailAccountId } from "./jmap-client";
import { getPrimaryMailboxId, sortMessagesByDate } from "./mail-helpers";
import { searchMailboxLocally } from "@/lib/search/local-mail-search";
import { postOneClickUnsubscribe } from "./one-click-unsubscribe";
import { sendMailCommand } from "./send-mail-command";
import { MAILBOX_MESSAGES_PAGE_SIZE } from "./mail-pagination";
import {
  flattenMailboxMessagesCache,
  nextMailboxPosition,
  patchMailboxMessagesCache,
  patchSingleMailboxMessageCache,
  removeMessagesFromMailboxCache,
  type MailboxMessagesCacheData,
  type MailboxMessagesPage,
} from "./mail-message-cache";
import {
  beginOptimisticMove,
  invalidateMoveLists,
  isMoveSessionCurrent,
  MAIL_MOVE_MUTATION_KEY,
  reinsertUndoneMessages,
  rollbackOptimisticMove,
  stopListReads,
  type MailMoveSnapshot,
} from "./mail-move-cache";
import { hasIncompleteBody } from "./mail-offline-snapshot";
import type { JmapEmailMessage } from "./types";

export type { MailMoveSnapshot } from "./mail-move-cache";

const RUNTIME_STALE_MS = 5 * 60_000;

export function useMailAccount() {
  const { isAuthenticated } = useAuth();
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: QUERY_KEYS.mailAccount(),
    queryFn: () => mailApiService.getAccountStatus(),
    enabled: isAuthenticated,
    staleTime: 60_000,
    retry: 1,
    placeholderData: () =>
      queryClient.getQueryData<
        Awaited<ReturnType<typeof mailApiService.getAccountStatus>>
      >(QUERY_KEYS.mailAccount()),
  });
}

export function useMailConfig() {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: QUERY_KEYS.mailConfig(),
    queryFn: () => mailApiService.getConfig(),
    enabled: isAuthenticated,
    staleTime: 5 * 60_000,
    retry: 1,
  });
}

export function useMailRuntime(enabled: boolean) {
  const queryClient = useQueryClient();
  const { isReady: isE2eeReady } = useE2ee();
  return useQuery<MailRuntime>({
    queryKey: QUERY_KEYS.mailRuntime(),
    queryFn: () => buildMailRuntime(),
    enabled: enabled && isE2eeReady,
    staleTime: RUNTIME_STALE_MS,
    retry: 1,
    placeholderData: () =>
      queryClient.getQueryData<MailRuntime>(QUERY_KEYS.mailRuntime()),
  });
}

export function useProvisionMailbox() {
  const queryClient = useQueryClient();
  const { user } = useAuth();

  return useMutation({
    mutationFn: async () => {
      if (!user?.id || !user.email) {
        throw new Error("Sign in before creating a mailbox.");
      }

      return bootstrapMailboxForAccount({
        userId: user.id,
        email: user.email,
        displayName: user.name ?? null,
      });
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: QUERY_KEYS.mailAccount(),
        }),
        queryClient.invalidateQueries({
          queryKey: QUERY_KEYS.mailRuntime(),
        }),
      ]);
    },
  });
}

export function useMailboxMessages(
  runtime: MailRuntime | undefined,
  mailboxId: string | null,
) {
  const queryClient = useQueryClient();
  const pageSize = runtime?.mailServerPolicy
    ? resolveMailboxMessagesPageSize(
        runtime.mailServerPolicy,
        MAILBOX_MESSAGES_PAGE_SIZE,
      )
    : MAILBOX_MESSAGES_PAGE_SIZE;

  return useInfiniteQuery({
    queryKey: QUERY_KEYS.mailMessages(mailboxId),
    enabled: Boolean(runtime && mailboxId),
    placeholderData: () => {
      const cached = queryClient.getQueryData<MailboxMessagesCacheData>(
        QUERY_KEYS.mailMessages(mailboxId),
      );
      if (!cached || !("pages" in cached)) {
        return undefined;
      }
      return cached as InfiniteData<MailboxMessagesPage, number>;
    },
    initialPageParam: 0,
    queryFn: async ({ pageParam }) => {
      if (!runtime || !mailboxId) {
        throw new Error("Your mailbox is not connected.");
      }
      const { messages, total } = await runtime.client.getMailboxMessages(
        runtime.session,
        mailboxId,
        {
          limit: pageSize,
          position: pageParam,
        },
      );
      return {
        messages: sortMessagesByDate(messages),
        total,
        position: pageParam,
      };
    },
    getNextPageParam: nextMailboxPosition,
  });
}

/** Server-side field search; `revision` stands in for the query in the cache key so no search text lands in it. */
export interface MailboxFieldSearch {
  filter: Record<string, unknown>;
  fields: MailSearchFieldValues;
  listFilters: MailListFilters;
  timezone?: string;
}

export function useMailboxFieldSearch(
  runtime: MailRuntime | undefined,
  mailboxId: string | null,
  search: MailboxFieldSearch | null,
  revision: number,
) {
  const pageSize = 40;
  return useInfiniteQuery({
    initialPageParam: 0,
    queryKey: QUERY_KEYS.mailSearchMessages(mailboxId, revision),
    enabled: Boolean(runtime && mailboxId && search),
    staleTime: 30_000,
    queryFn: async ({ pageParam }) => {
      if (!runtime || !mailboxId || !search) {
        throw new Error("Your mailbox is not connected.");
      }
      const local = await searchMailboxLocally({
        runtime,
        mailboxId,
        ...search,
      });
      if (local) {
        return {
          messages: sortMessagesByDate(local.messages),
          total: local.messages.length,
          position: 0,
          coverage: local.coverage,
        };
      }
      const { messages, total } =
        await runtime.client.searchMailboxMessagesWithFilter(
          runtime.session,
          mailboxId,
          search.filter,
          pageSize,
          pageParam,
        );
      return {
        messages: sortMessagesByDate(messages),
        total,
        position: pageParam,
        coverage: null,
      };
    },
    getNextPageParam: nextMailboxPosition,
  });
}

export function useCachedMessage(
  messageId: string,
): JmapEmailMessage | undefined {
  const queryClient = useQueryClient();
  const lists = queryClient.getQueriesData<MailboxMessagesCacheData>({
    queryKey: QUERY_KEYS.mailMessagesAll(),
  });
  for (const [, data] of lists) {
    const found = flattenMailboxMessagesCache(data).find(
      (message) => message.id === messageId,
    );
    if (found) return found;
  }
  return undefined;
}

/** Loads one message, seeded from any cached mailbox list that already holds it. */
export function useMailMessage(
  runtime: MailRuntime | undefined,
  messageId: string,
) {
  const listCopy = useCachedMessage(messageId);
  // List rows hold no body text and snapshot copies may be capped; the reader always gets the full message.
  const cached =
    listCopy && !hasIncompleteBody(listCopy) ? listCopy : undefined;
  return useQuery<JmapEmailMessage | null>({
    queryKey: QUERY_KEYS.mailMessage(messageId),
    enabled: Boolean(messageId) && (Boolean(cached) || Boolean(runtime)),
    initialData: cached,
    queryFn: async () => {
      if (cached) return cached;
      // Non-null: the query is only enabled once runtime (or a cached copy) exists.
      const list = await runtime!.client.getMessagesByIds(runtime!.session, [
        messageId,
      ]);
      return list.find((message) => message.id === messageId) ?? null;
    },
  });
}

/** The message compose was opened on, kept when it goes: an autosave replaces the draft on the server, so the next sync reads the old copy as gone. */
export function useComposeSourceMessage(runtime: MailRuntime | undefined, messageId: string): JmapEmailMessage | null {
  const loaded = useMailMessage(runtime, messageId).data ?? null;
  const [kept, setKept] = useState(loaded);
  if (loaded && loaded !== kept) setKept(loaded);
  return loaded ?? kept;
}

function patchManyMessagesInCache(
  queryClient: ReturnType<typeof useQueryClient>,
  messageIds: string[],
  patch: (msg: JmapEmailMessage) => Partial<JmapEmailMessage>,
) {
  const idSet = new Set(messageIds);
  const lists = queryClient.getQueriesData<MailboxMessagesCacheData>({
    queryKey: QUERY_KEYS.mailMessagesAll(),
  });
  for (const [key, data] of lists) {
    if (!data) continue;
    const updated = patchMailboxMessagesCache(data, idSet, patch);
    if (updated) {
      queryClient.setQueryData(key, updated);
    }
  }
  for (const messageId of messageIds) {
    patchSingleMessageInCache(queryClient, messageId, patch);
  }
}

function patchMessageInCache(
  queryClient: ReturnType<typeof useQueryClient>,
  messageId: string,
  patch: (msg: JmapEmailMessage) => Partial<JmapEmailMessage>,
) {
  const lists = queryClient.getQueriesData<MailboxMessagesCacheData>({
    queryKey: QUERY_KEYS.mailMessagesAll(),
  });
  for (const [key, data] of lists) {
    if (!data) continue;
    const updated = patchSingleMailboxMessageCache(data, messageId, patch);
    if (updated) {
      queryClient.setQueryData(key, updated);
    }
  }
}

/** Reverts a finished move by restoring each message's original mailboxes; callbacks run even if the caller unmounted. */
export function useUndoMailMove(
  runtime: MailRuntime | undefined,
  callbacks: {
    onSuccess?: (snapshot: MailMoveSnapshot, restored: number) => void;
    onError?: (error: Error) => void;
  } = {},
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: MAIL_MOVE_MUTATION_KEY,
    onSuccess: (elsewhere, snapshot) => {
      if (!isMoveSessionCurrent(snapshot)) return;
      // Undo showed these in their old folders before the server said that they are somewhere else.
      for (const { id, mailboxIds } of elsewhere)
        beginOptimisticMove(queryClient, [id], Object.keys(mailboxIds)[0] ?? null);
      callbacks.onSuccess?.(snapshot, snapshot.restores.length - elsewhere.length);
    },
    onError: (error, snapshot) => {
      if (isMoveSessionCurrent(snapshot)) callbacks.onError?.(error);
    },
    mutationFn: async (snapshot: MailMoveSnapshot) => {
      if (!runtime || !snapshot.targetMailboxId) throw new Error("Your mailbox is not connected.");
      return runtime.client.restoreMessageMailboxes(
        runtime.session,
        snapshot.restores,
        snapshot.targetMailboxId,
      );
    },
    onMutate: async (snapshot) => {
      await stopListReads(queryClient);
      reinsertUndoneMessages(queryClient, snapshot);
    },
    onSettled: (_data, _error, snapshot) =>
      invalidateMoveLists(queryClient, snapshot),
  });
}

function resolveTrashMailboxId(runtime: MailRuntime | undefined) {
  return getPrimaryMailboxId(runtime?.mailboxes ?? [], "trash");
}

/** Without a Trash folder nothing moves, because mail that was only thrown away must stay recoverable. */
function requireTrashMailboxId(runtime: MailRuntime): string {
  const trashMailboxId = resolveTrashMailboxId(runtime);
  if (!trashMailboxId) throw new Error("Trash folder not found.");
  return trashMailboxId;
}

/** Message ids the user marked unread while viewing — skip mark-as-read until they leave. */
const suppressMarkAsReadIds = new Set<string>();

export function suppressMarkAsRead(messageId: string) {
  suppressMarkAsReadIds.add(messageId);
}

export function releaseMarkAsReadSuppression(messageId: string) {
  suppressMarkAsReadIds.delete(messageId);
}

/** Patch the single message detail query so the detail screen updates immediately. */
function patchSingleMessageInCache(
  queryClient: ReturnType<typeof useQueryClient>,
  messageId: string,
  patch: (msg: JmapEmailMessage) => Partial<JmapEmailMessage>,
) {
  const key = QUERY_KEYS.mailMessage(messageId);
  const data = queryClient.getQueryData<JmapEmailMessage>(key);
  if (data) {
    queryClient.setQueryData(key, { ...data, ...patch(data) });
  }
}

/** What a move or delete reports; it travels with the mutation because a second `mutate` drops the callbacks of the first. */
export interface MailRemovalOutcome {
  /** `left` is the mail a permanent delete left alone because it was no longer in the folder. */
  onRemoved?: (snapshot: MailMoveSnapshot | undefined, left: MailMailboxRestore[]) => void;
  onRemoveFailed?: (error: Error) => void;
}

export type MailRemovalInput = MailRemovalOutcome & { messageId: string };

type BulkRemovalInput = MailRemovalOutcome & { messageIds: string[] };

export function useMailMutations(runtime: MailRuntime | undefined) {
  const queryClient = useQueryClient();

  /** Mutations are only reachable with a connected mailbox, but a race must reject cleanly instead of crashing. */
  const requireRuntime = () => {
    if (!runtime) throw new Error("Your mailbox is not connected.");
    return runtime;
  };

  const invalidateMessages = () => {
    queryClient
      .invalidateQueries({ queryKey: QUERY_KEYS.mailMessagesAll() })
      .catch(() => undefined);
  };
  const cancelKeywordReads = () =>
    cancelKeywordQueries(queryClient);
  /** Undoes a keyword the server refused, also on the open message, which no list read corrects. */
  const putBackKeyword = (messageId: string, keyword: string, enabled: boolean) => {
    setMessageKeywordInCaches(queryClient, messageId, keyword, enabled);
    invalidateMessages();
  };

  const markAsRead = useMutation({
    mutationFn: (messageId: string) => {
      if (suppressMarkAsReadIds.has(messageId)) {
        return Promise.resolve();
      }
      const rt = requireRuntime();
      return rt.client.markAsRead(rt.session, messageId);
    },
    onMutate: async (messageId) => {
      if (suppressMarkAsReadIds.has(messageId)) return;
      const resume = await cancelKeywordReads();
      if (suppressMarkAsReadIds.has(messageId)) return resume;
      setMessageKeywordInCaches(queryClient, messageId, "$seen", true);
      return resume;
    },
    onError: (_error, messageId) => putBackKeyword(messageId, "$seen", false),
    onSettled: (_data, _error, _variables, resume) => {
      resume?.().catch(() => undefined);
    },
  });

  const toggleFlagged = useMutation({
    mutationFn: (input: { messageId: string; flagged: boolean }) => {
      const rt = requireRuntime();
      return rt.client.toggleFlagged(
        rt.session,
        input.messageId,
        input.flagged,
      );
    },
    onMutate: async (input) => {
      const resume = await cancelKeywordReads();
      setMessageKeywordInCaches(queryClient, input.messageId, "$flagged", input.flagged);
      return resume;
    },
    onError: (_error, input) => putBackKeyword(input.messageId, "$flagged", !input.flagged),
    onSettled: (_data, _error, _variables, resume) => {
      resume?.().catch(() => undefined);
    },
  });

  const markAsUnread = useMutation({
    mutationFn: (messageId: string) => {
      const rt = requireRuntime();
      return rt.client.markAsUnread(rt.session, messageId);
    },
    onMutate: async (messageId) => {
      const resume = await cancelKeywordReads();
      setMessageKeywordInCaches(queryClient, messageId, "$seen", false);
      return resume;
    },
    onError: (_error, messageId) => putBackKeyword(messageId, "$seen", true),
    onSettled: (_data, _error, _variables, resume) => {
      resume?.().catch(() => undefined);
    },
  });

  const beginMove = async (messageIds: string[], targetMailboxId: string | null) => {
    await stopListReads(queryClient);
    return beginOptimisticMove(queryClient, messageIds, targetMailboxId);
  };

  const settleRemoval = {
    mutationKey: MAIL_MOVE_MUTATION_KEY,
    onSuccess: (left: MailMailboxRestore[] | void, input: MailRemovalOutcome, snapshot: MailMoveSnapshot | undefined) => {
      if (isMoveSessionCurrent(snapshot)) input.onRemoved?.(snapshot, left ?? []);
    },
    onError: (error: Error, input: MailRemovalOutcome, snapshot: MailMoveSnapshot | undefined) => {
      if (!isMoveSessionCurrent(snapshot)) return;
      rollbackOptimisticMove(queryClient, snapshot);
      input.onRemoveFailed?.(error);
    },
    onSettled: (left: MailMailboxRestore[] | void, _error: unknown, _input: MailRemovalOutcome, snapshot: MailMoveSnapshot | undefined) =>
      invalidateMoveLists(queryClient, snapshot, left ?? []),
  };

  const moveToTrash = useMutation({
    ...settleRemoval,
    mutationFn: ({ messageId }: MailRemovalInput) => {
      const rt = requireRuntime();
      return rt.client.moveToMailbox(rt.session, messageId, requireTrashMailboxId(rt));
    },
    onMutate: ({ messageId }) =>
      beginMove([messageId], resolveTrashMailboxId(runtime)),
  });

  const deleteMessage = useMutation({
    ...settleRemoval,
    mutationFn: ({ messageId, folderId }: MailRemovalInput & { folderId: string }) => {
      const rt = requireRuntime();
      return rt.client.destroyMessagesIn(rt.session, [messageId], folderId);
    },
    onMutate: ({ messageId }) =>
      beginMove([messageId], null),
  });

  const moveToMailbox = useMutation({
    ...settleRemoval,
    mutationFn: (input: MailRemovalInput & { targetMailboxId: string }) => {
      const rt = requireRuntime();
      return rt.client.moveToMailbox(
        rt.session,
        input.messageId,
        input.targetMailboxId,
      );
    },
    onMutate: (input) =>
      beginMove([input.messageId], input.targetMailboxId),
  });

  const setMessageLabel = useMutation({
    mutationFn: (input: {
      messageId: string;
      labelId: string;
      assigned: boolean;
    }) => {
      const rt = requireRuntime();
      return rt.client.setMessageLabel(
        rt.session,
        input.messageId,
        input.labelId,
        input.assigned,
      );
    },
    onMutate: async (input) => {
      const resume = await cancelKeywordReads();
      const keywordKey = `label:${input.labelId}` as const;
      setMessageKeywordInCaches(queryClient, input.messageId, keywordKey, input.assigned);
      return resume;
    },
    onError: (_error, input) => putBackKeyword(input.messageId, `label:${input.labelId}`, !input.assigned),
    onSettled: (_data, _error, _variables, resume) => {
      resume?.().catch(() => undefined);
    },
  });

  const bulkMarkAsRead = useMutation({
    mutationFn: (messageIds: string[]) => {
      const rt = requireRuntime();
      return rt.client.bulkMarkAsRead(rt.session, messageIds);
    },
    onMutate: async (messageIds) => {
      const resume = await cancelKeywordReads();
      patchManyMessagesInCache(queryClient, messageIds, (msg) => ({
        keywords: { ...msg.keywords, $seen: true },
      }));
      return resume;
    },
    onError: () => invalidateMessages(),
    onSettled: (_data, _error, _variables, resume) => {
      resume?.().catch(() => undefined);
    },
  });

  const bulkMarkAsUnread = useMutation({
    mutationFn: (messageIds: string[]) => {
      const rt = requireRuntime();
      return rt.client.bulkMarkAsUnread(rt.session, messageIds);
    },
    onMutate: async (messageIds) => {
      const resume = await cancelKeywordReads();
      patchManyMessagesInCache(queryClient, messageIds, (msg) => {
        const keywords = { ...msg.keywords };
        delete keywords.$seen;
        return { keywords };
      });
      return resume;
    },
    onError: () => invalidateMessages(),
    onSettled: (_data, _error, _variables, resume) => {
      resume?.().catch(() => undefined);
    },
  });

  const bulkSetKeyword = useMutation({
    mutationFn: ({ ids, keyword, enabled }: { ids: string[]; keyword: string; enabled: boolean }) => {
      const rt = requireRuntime();
      return rt.client.bulkSetKeyword(rt.session, ids, keyword, enabled);
    },
    onMutate: async ({ ids, keyword, enabled }) => {
      const resume = await cancelKeywordReads();
      patchManyMessagesInCache(queryClient, ids, (msg) => keywordPatch(msg, keyword, enabled));
      return resume;
    },
    onError: () => invalidateMessages(),
    onSettled: (_data, _error, _variables, resume) => {
      resume?.().catch(() => undefined);
    },
  });

  // These settle only after the lists were read again, so swiped rows are gone before they reset.
  const bulkMoveToTrash = useMutation({
    ...settleRemoval,
    mutationFn: ({ messageIds }: BulkRemovalInput) => {
      const rt = requireRuntime();
      return rt.client.bulkMoveToMailbox(rt.session, messageIds, requireTrashMailboxId(rt));
    },
    onMutate: ({ messageIds }) =>
      beginMove(messageIds, resolveTrashMailboxId(runtime)),
  });

  const bulkMoveToMailbox = useMutation({
    ...settleRemoval,
    mutationFn: (input: BulkRemovalInput & { targetMailboxId: string }) => {
      const rt = requireRuntime();
      return rt.client.bulkMoveToMailbox(
        rt.session,
        input.messageIds,
        input.targetMailboxId,
      );
    },
    onMutate: (input) =>
      beginMove(input.messageIds, input.targetMailboxId),
  });

  const bulkDestroyMessages = useMutation({
    ...settleRemoval,
    mutationFn: ({ messageIds, folderId }: BulkRemovalInput & { folderId: string }) => {
      const rt = requireRuntime();
      return rt.client.destroyMessagesIn(rt.session, messageIds, folderId);
    },
    onMutate: ({ messageIds }) =>
      beginMove(messageIds, null),
  });

  const emptyMailbox = useMutation({
    mutationFn: async (targetMailboxId: string) => {
      const rt = requireRuntime();
      // Mail on its way out would still be listed here and deleted for good.
      if (queryClient.isMutating({ mutationKey: MAIL_MOVE_MUTATION_KEY }) > 0)
        throw new Error("Nothing was deleted, because mail is still being moved. Try again in a moment.");
      const { deletedIds } = await rt.client.emptyMailbox(rt.session, targetMailboxId);
      return deletedIds.length;
    },
    onSettled: (_count, _error, targetMailboxId) =>
      queryClient.invalidateQueries({
        queryKey: QUERY_KEYS.mailMessages(targetMailboxId),
      }),
  });

  const markMailboxAsRead = useMutation({
    mutationFn: (targetMailboxId: string) => {
      const rt = requireRuntime();
      return rt.client.markMailboxAsRead(rt.session, targetMailboxId);
    },
    onMutate: async (targetMailboxId) => {
      const session = captureSessionDataScope();
      const resume = await cancelKeywordReads();
      const key = QUERY_KEYS.mailMessages(targetMailboxId);
      const previous = queryClient.getQueryData<MailboxMessagesCacheData>(key);
      const unreadIds = new Set(
        flattenMailboxMessagesCache(previous)
          .filter((message) => !message.keywords?.["$seen"])
          .map((message) => message.id),
      );
      const patched = previous
        ? patchMailboxMessagesCache(previous, unreadIds, (message) => ({
            keywords: { ...message.keywords, $seen: true },
          }))
        : null;
      if (patched) queryClient.setQueryData(key, patched);
      return { resume, previous, session };
    },
    onError: (_error, targetMailboxId, context) => {
      if (context?.previous && isSessionDataScopeCurrent(context.session)) {
        queryClient.setQueryData(
          QUERY_KEYS.mailMessages(targetMailboxId),
          context.previous,
        );
      }
    },
    onSettled: (_count, _error, targetMailboxId, context) => {
      context?.resume().catch(() => undefined);
      queryClient
        .invalidateQueries({ queryKey: QUERY_KEYS.mailMessages(targetMailboxId) })
        .catch(() => undefined);
    },
  });

  return {
    markAsRead,
    markAsUnread,
    toggleFlagged,
    moveToTrash,
    deleteMessage,
    moveToMailbox,
    setMessageLabel,
    bulkMarkAsRead,
    bulkMarkAsUnread,
    bulkSetKeyword,
    bulkMoveToTrash,
    bulkMoveToMailbox,
    bulkDestroyMessages,
    emptyMailbox,
    markMailboxAsRead,
  };
}

export interface ComposeMessageInput {
  recovery: MailSendRecovery;
  sendScope: string;
  contentFingerprint?: string;
  isCurrent?: () => boolean;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  textBody: string;
  htmlBody?: string;
  identityId?: string | null;
  previousDraftId?: string | null;
  attachments?: JmapAttachmentInput[];
  pgpMimeCiphertext?: JmapPgpMimeCiphertext;
  pgpMimeMessage?: string;
  signedMimeMessage?: string;
  sentCopyCiphertext: JmapPgpMimeCiphertext | null;
  inReplyTo?: string[];
  references?: string[];
  answersMasked?: boolean;
  hold?: MailSendHold;
  onSubmitting?: () => Promise<void>;
  onFinished?: () => void;
}

/** Identity plus drafts/sent mailboxes for sending, or `null` when the runtime is not ready or has no usable identity. */
export function resolveComposeContext(
  runtime: MailRuntime | undefined,
  identityId?: string | null,
): {
  identityId: string;
  fromEmail: string;
  fromName: string | null;
  draftsMailboxId: string;
  sentMailboxId: string | null;
} | null {
  if (!runtime) return null;
  const identity = findMailSender(runtime.identities, identityId) ?? runtime.identities[0];
  if (!identity?.email) return null;

  const draftsMailboxId =
    getPrimaryMailboxId(runtime.mailboxes, "drafts") ??
    runtime.mailboxes[0]?.id ??
    null;
  if (!draftsMailboxId) return null;

  return {
    identityId: identity.id,
    fromEmail: identity.email,
    fromName: identity.name ?? null,
    draftsMailboxId,
    sentMailboxId: getPrimaryMailboxId(runtime.mailboxes, "sent"),
  };
}

function cancelKeywordQueries(queryClient: ReturnType<typeof useQueryClient>) {
  return cancelMailMessageReads(queryClient, [
    QUERY_KEYS.mailMessagesAll(),
    QUERY_KEYS.mailThreadsAll(),
    QUERY_KEYS.mailMessageDetailsAll(),
  ]);
}

function keywordPatch(message: JmapEmailMessage, keyword: string, enabled: boolean) {
  const keywords = { ...message.keywords };
  if (enabled || keyword === "$flagged") keywords[keyword] = enabled;
  else delete keywords[keyword];
  return { keywords };
}

function setMessageKeywordInCaches(
  queryClient: ReturnType<typeof useQueryClient>,
  messageId: string,
  keyword: string,
  enabled: boolean,
) {
  const patch = (msg: JmapEmailMessage) => keywordPatch(msg, keyword, enabled);
  patchMessageInCache(queryClient, messageId, patch);
  patchSingleMessageInCache(queryClient, messageId, patch);
}

/** Lists and SimpleLogin honour a command only from the address the message was delivered to. */
function resolveReceivingContext(runtime: MailRuntime, message: JmapEmailMessage) {
  const commandFrom = resolveMailCommandFrom(runtime.identities, message);
  return commandFrom ? resolveComposeContext(runtime, commandFrom.identityId) : null;
}

/** Runs or undoes a SimpleLogin forward's alias action and keeps the message's done keyword in sync. */
export function useSimpleLoginAliasAction(runtime: MailRuntime | undefined) {
  const queryClient = useQueryClient();
  const setDone = (messageId: string, done: boolean) =>
    setMessageKeywordInCaches(queryClient, messageId, SIMPLELOGIN_DONE_KEYWORD, done);

  return useMutation({
    mutationFn: async ({
      message,
      mode,
    }: {
      message: JmapEmailMessage;
      mode: SimpleLoginActionMode;
    }) => {
      const action = getSimpleLoginForward(message)?.action;
      if (!runtime || !action) {
        throw new Error("Your mailbox is not connected.");
      }
      if (mode === "undo") {
        if (!action.undo) throw new Error("SimpleLogin can't undo this here.");
        await runtime.client.setMessageKeyword(
          runtime.session,
          message.id,
          SIMPLELOGIN_DONE_KEYWORD,
          false,
        );
        await WebBrowser.openBrowserAsync(action.undo.url);
        return { action, mode };
      }
      if (action.target.type === "https") {
        await WebBrowser.openBrowserAsync(action.target.url);
      } else {
        const context = resolveReceivingContext(runtime, message);
        if (!context) {
          throw new Error(
            "Could not find the address this message was sent to.",
          );
        }
        await sendMailCommand(runtime, context, `simplelogin:${message.id}`, action.target);
      }
      await runtime.client
        .setMessageKeyword(
          runtime.session,
          message.id,
          SIMPLELOGIN_DONE_KEYWORD,
          true,
        )
        .catch(() => undefined);
      return { action, mode };
    },
    onMutate: async ({ message, mode }) => {
      const resume = await cancelKeywordQueries(queryClient);
      setDone(message.id, mode === "run");
      return resume;
    },
    onError: (_error, { message, mode }) => setDone(message.id, mode !== "run"),
    onSettled: (_data, _error, _variables, resume) => {
      resume?.().catch(() => undefined);
    },
  });
}

type UnsubscribeAction = Exclude<MailUnsubscribeTarget, { type: "https" }>;

/** Tries the one-click POST, then the mailto command, and returns the one that worked; the last failure is thrown. */
async function runUnsubscribeActions(
  runtime: MailRuntime,
  context: ReturnType<typeof resolveReceivingContext>,
  message: JmapEmailMessage,
  [target, ...rest]: UnsubscribeAction[],
): Promise<UnsubscribeAction> {
  if (!target) throw new Error("This message can't be unsubscribed here.");
  try {
    if (target.type === "one-click") {
      await postOneClickUnsubscribe(target.url);
    } else if (context) {
      await sendMailCommand(runtime, context, `unsubscribe:${message.id}`, target);
    } else {
      throw new Error("Could not find the address this message was sent to.");
    }
    return target;
  } catch (error) {
    if (rest.length === 0) throw error;
    return runUnsubscribeActions(runtime, context, message, rest);
  }
}

/** Unsubscribes on the device by one-click POST, else the mailto command; the sender's page is only opened, so it is never marked done. */
export function useMailUnsubscribeAction(runtime: MailRuntime | undefined) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (message: JmapEmailMessage): Promise<"unsubscribed" | "requested" | "opened"> => {
      if (!runtime) throw new Error("Your mailbox is not connected.");
      const context = resolveReceivingContext(runtime, message);
      const unsubscribe = getMailUnsubscribe(message, { allowOneClick: true, allowMailto: context !== null });
      if (!unsubscribe) throw new Error("This message can't be unsubscribed here.");
      const [first] = unsubscribe.targets;
      if (first?.type === "https") {
        await WebBrowser.openBrowserAsync(first.url);
        return "opened";
      }
      // The confirmation named the first way's address, so a later way may only use that same one.
      const named = first && unsubscribeAddress(runtime.identities, message, first);
      const actions = unsubscribe.targets.filter(
        (target): target is UnsubscribeAction =>
          target.type !== "https" && unsubscribeAddress(runtime.identities, message, target) === named,
      );
      const used = await runUnsubscribeActions(runtime, context, message, actions);
      if (used.type === "mailto" && used.general) return "requested";
      await runtime.client
        .setMessageKeyword(runtime.session, message.id, MAIL_UNSUBSCRIBED_KEYWORD, true)
        .catch(() => undefined);
      return "unsubscribed";
    },
    onMutate: () =>
      cancelKeywordQueries(queryClient),
    onSuccess: (outcome, message) => {
      if (outcome === "unsubscribed") {
        setMessageKeywordInCaches(queryClient, message.id, MAIL_UNSUBSCRIBED_KEYWORD, true);
      }
    },
    onSettled: (_data, _error, _variables, resume) => {
      resume?.().catch(() => undefined);
    },
  });
}

/** Submits a message and, once the server accepted it, takes its copy out of Drafts. */
export async function sendComposedMessage(
  queryClient: QueryClient,
  runtime: MailRuntime,
  input: ComposeMessageInput,
): Promise<SentJmapMessage> {
  const session = captureSessionDataScope();
  const refreshedRuntime = await input.recovery.run(() => refreshMailRuntimePolicy(runtime));
  // Compose is closed by now, so the account may have signed out while the policy loaded.
  assertMailSendCurrent(input);
  const { encryptedAtRest, mailServerPolicy } = refreshedRuntime;
  // Only what was refreshed: folders and identities may have changed since compose handed this runtime over.
  queryClient.setQueryData<MailRuntime>(QUERY_KEYS.mailRuntime(), (current) =>
    current && {
      ...current,
      encryptedAtRest,
      mailServerPolicy,
      pickerIdentities: capIdentitiesForPicker(current.identities, mailServerPolicy),
    },
  );

  const context = resolveComposeContext(refreshedRuntime, input.identityId);
  if (!context) {
    throw new Error("Your mailbox is not ready to send messages yet.");
  }

  const allRecipients = [
    ...input.to,
    ...(input.cc ?? []),
    ...(input.bcc ?? []),
  ];
  if (
    !shouldEncryptOutgoingMail(
      allRecipients,
      refreshedRuntime.config.defaultDomain,
    )
  ) {
    await input.recovery.run(() => refreshedRuntime.client.ensureEncryptOnAppendDisabled(refreshedRuntime.session));
  }

  const receipt = await refreshedRuntime.client.sendMessage(refreshedRuntime.session, {
    recovery: input.recovery,
    sendScope: input.sendScope,
    contentFingerprint: input.contentFingerprint,
    isCurrent: input.isCurrent,
    // The replaced draft stays when another compose has opened it since.
    isUiCurrent: () => false,
    getCurrentDraftId: getCurrentMailComposeDraftId,
    draftsMailboxId: context.draftsMailboxId,
    sentMailboxId: context.sentMailboxId,
    fromEmail: context.fromEmail,
    fromName: context.fromName,
    to: input.to,
    cc: input.cc,
    bcc: input.bcc,
    subject: input.subject,
    textBody: input.textBody,
    htmlBody: input.htmlBody,
    identityId: context.identityId,
    previousDraftId: input.previousDraftId ?? undefined,
    onSubmitting: input.onSubmitting,
    onFinished: input.onFinished,
    attachments: input.attachments,
    pgpMimeCiphertext: input.pgpMimeCiphertext,
    pgpMimeMessage: input.pgpMimeMessage,
    signedMimeMessage: input.signedMimeMessage,
    sentCopyCiphertext: input.sentCopyCiphertext,
    inReplyTo: input.inReplyTo,
    references: input.references,
    answersMasked: input.answersMasked,
    hold: input.hold,
  });

  completeMailSendAttempt(getPrimaryMailAccountId(runtime.session), input.sendScope);
  // Accepted after a sign-out: the lists in memory are the next account's.
  if (!isSessionDataScopeCurrent(session)) return receipt;
  const draftId = input.previousDraftId?.trim();
  if (draftId && draftId !== getCurrentMailComposeDraftId()) {
    const lists = queryClient.getQueriesData<MailboxMessagesCacheData>({
      queryKey: QUERY_KEYS.mailMessagesAll(),
    });
    for (const [key, data] of lists) {
      if (!data) continue;
      const updated = removeMessagesFromMailboxCache(
        data,
        new Set([draftId]),
      );
      if (updated) {
        queryClient.setQueryData(key, updated);
      }
    }
    queryClient.removeQueries({
      queryKey: QUERY_KEYS.mailMessage(draftId),
    });
  }
  queryClient.invalidateQueries({ queryKey: QUERY_KEYS.mailMessagesAll() });
  return receipt;
}
