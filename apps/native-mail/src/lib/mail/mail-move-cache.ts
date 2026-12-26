import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { cancelMailMessageReads } from "@workspace/calendar-client/mail-query-coordination";
import {
  collectMailboxRestores,
  type MailMailboxRestore,
} from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import {
  captureSessionDataScope,
  isSessionDataScopeCurrent,
  type SessionDataScope,
} from "@workspace/native-core/lib/session-data-lifecycle";
import {
  flattenMailboxMessagesCache,
  insertMessagesIntoMailboxCache,
  removeMessagesFromMailboxCache,
  patchMailboxMessagesCache,
  type MailboxMessagesCacheData,
} from "./mail-message-cache";
import type { JmapEmailMessage } from "./types";

/** Shared by every move, so lists wait for the last of several quick ones instead of bringing the others back. */
export const MAIL_MOVE_MUTATION_KEY = ["mail-move"] as const;

/** Cache state captured before a move or delete, used to roll back a failure or undo a finished move. */
export interface MailMoveSnapshot {
  session: SessionDataScope | null;
  messageIds: string[];
  messages: JmapEmailMessage[];
  restores: MailMailboxRestore[];
  previousLists: [QueryKey, MailboxMessagesCacheData][];
  previousDetails: [QueryKey, JmapEmailMessage][];
  targetMailboxId: string | null;
}

/** False once the account that moved the mail has left: its mail never returns to the cleared cache, and its toasts stay silent. */
export function isMoveSessionCurrent(snapshot: MailMoveSnapshot | undefined): boolean {
  return snapshot === undefined || isSessionDataScopeCurrent(snapshot.session);
}

function isTargetListKey(key: QueryKey, targetMailboxId: string | null) {
  return targetMailboxId !== null && key[2] === targetMailboxId;
}

/** Removes messages from every cached list except the target's; `targetMailboxId` null means a permanent delete. */
export function beginOptimisticMove(
  queryClient: QueryClient,
  messageIds: string[],
  targetMailboxId: string | null,
): MailMoveSnapshot {
  const idSet = new Set(messageIds);
  const found = new Map<string, JmapEmailMessage>();
  const previousDetails: MailMoveSnapshot["previousDetails"] = [];
  for (const messageId of messageIds) {
    const detail = queryClient.getQueryData<JmapEmailMessage | null>(
      QUERY_KEYS.mailMessage(messageId),
    );
    if (detail) {
      found.set(messageId, detail);
      previousDetails.push([QUERY_KEYS.mailMessage(messageId), detail]);
      // A message being deleted stays readable while its reader slides away.
      if (targetMailboxId) {
        queryClient.setQueryData(QUERY_KEYS.mailMessage(messageId), {
          ...detail,
          mailboxIds: { [targetMailboxId]: true },
        });
      }
    }
  }
  const previousLists: MailMoveSnapshot["previousLists"] = [];
  const lists = queryClient.getQueriesData<MailboxMessagesCacheData>({
    queryKey: QUERY_KEYS.mailMessagesAll(),
  });
  for (const [key, data] of lists) {
    if (!data) continue;
    for (const message of flattenMailboxMessagesCache(data)) {
      if (idSet.has(message.id) && !found.has(message.id)) {
        found.set(message.id, message);
      }
    }
    const updated =
      targetMailboxId !== null && isTargetListKey(key, targetMailboxId)
        ? patchMailboxMessagesCache(data, idSet, () => ({
            mailboxIds: { [targetMailboxId]: true },
          }))
        : removeMessagesFromMailboxCache(data, idSet);
    if (!updated) continue;
    previousLists.push([key, data]);
    queryClient.setQueryData(key, updated);
  }
  const messages = messageIds.flatMap((id) => {
    const message = found.get(id);
    return message ? [message] : [];
  });
  return {
    session: captureSessionDataScope(),
    messageIds,
    messages,
    restores: collectMailboxRestores(messages),
    previousLists,
    previousDetails,
    targetMailboxId,
  };
}

/** Next pages that moves interrupted, read on once the last of those moves has settled. */
const interruptedPages = new WeakMap<QueryClient, (() => Promise<void>)[]>();

/** Stops list reads under way, whose older answer would undo what a move or its Undo is about to show; settling reads them again. */
export async function stopListReads(queryClient: QueryClient): Promise<void> {
  const queryKey = QUERY_KEYS.mailMessagesAll();
  const reads = queryClient
    .getQueryCache()
    .findAll({ queryKey, predicate: ({ state }) => state.fetchStatus !== "idle" });
  const hasNextPage = reads.some(({ state }) => state.fetchMeta?.fetchMore);
  const resume = await cancelMailMessageReads(queryClient, [queryKey]);
  for (const query of reads) query.invalidate();
  if (hasNextPage)
    interruptedPages.set(queryClient, [...(interruptedPages.get(queryClient) ?? []), resume]);
}

/** Puts back only this move's messages, so a failure never revives mail moved after it. */
export function rollbackOptimisticMove(
  queryClient: QueryClient,
  snapshot: MailMoveSnapshot | undefined,
) {
  if (snapshot) reinsertUndoneMessages(queryClient, snapshot);
}

/** Marks what the move touched as stale, and the folders that mail it left alone is in now; the last of several overlapping moves refetches what all of them left stale. */
export async function invalidateMoveLists(
  queryClient: QueryClient,
  snapshot: MailMoveSnapshot | undefined,
  left: readonly MailMailboxRestore[] = [],
) {
  if (!isMoveSessionCurrent(snapshot)) return;
  if (!snapshot) {
    return queryClient.invalidateQueries({
      queryKey: QUERY_KEYS.mailMessagesAll(),
    });
  }
  const lists: QueryKey[] = snapshot.previousLists.map(([key]) => key);
  const details: QueryKey[] = snapshot.previousDetails.map(([key]) => key);
  if (snapshot.targetMailboxId) {
    lists.push(QUERY_KEYS.mailMessages(snapshot.targetMailboxId));
  }
  for (const { mailboxIds } of left) lists.push(...Object.keys(mailboxIds).map(QUERY_KEYS.mailMessages));
  const othersPending =
    queryClient.isMutating({ mutationKey: MAIL_MOVE_MUTATION_KEY }) > 1;
  await Promise.all(
    [...lists, ...details].map((queryKey) =>
      queryClient.invalidateQueries({ queryKey, refetchType: "none" }),
    ),
  );
  if (othersPending) return;
  const refetchStale = (queryKey: QueryKey) =>
    queryClient.refetchQueries({
      queryKey,
      type: "active",
      predicate: (query) => query.state.isInvalidated,
    });
  await Promise.all([
    refetchStale(QUERY_KEYS.mailMessagesAll()),
    ...(snapshot.targetMailboxId === null ? [] : details.map(refetchStale)),
  ]);
  // Another move that began during that read stopped it, and reads the pages on itself.
  if (queryClient.isMutating({ mutationKey: MAIL_MOVE_MUTATION_KEY }) > 1) return;
  const pages = interruptedPages.get(queryClient) ?? [];
  interruptedPages.delete(queryClient);
  for (const resume of pages) resume().catch(() => undefined);
}

/** Puts undone messages back into the lists they left and drops them from the target list. */
export function reinsertUndoneMessages(
  queryClient: QueryClient,
  snapshot: MailMoveSnapshot,
) {
  if (!isMoveSessionCurrent(snapshot)) return;
  const idSet = new Set(snapshot.messageIds);
  for (const [key, data] of snapshot.previousDetails)
    queryClient.setQueryData(key, data);
  for (const [key, previous] of snapshot.previousLists) {
    const current = queryClient.getQueryData<MailboxMessagesCacheData>(key);
    if (!current) {
      queryClient.setQueryData(key, previous);
      continue;
    }
    const restored = flattenMailboxMessagesCache(previous).filter((message) =>
      idSet.has(message.id),
    );
    const updated = insertMessagesIntoMailboxCache(current, restored);
    if (updated) queryClient.setQueryData(key, updated);
  }
  if (snapshot.targetMailboxId) {
    const targetKey = QUERY_KEYS.mailMessages(snapshot.targetMailboxId);
    const target =
      queryClient.getQueryData<MailboxMessagesCacheData>(targetKey);
    const removedIds = new Set(
      snapshot.restores
        .filter((entry) => !entry.mailboxIds[snapshot.targetMailboxId ?? ""])
        .map((entry) => entry.id),
    );
    const updated = target
      ? removeMessagesFromMailboxCache(target, removedIds)
      : null;
    if (updated) queryClient.setQueryData(targetKey, updated);
  }
}
