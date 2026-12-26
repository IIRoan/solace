import {
  MAIL_KEY_CONTINUITY_ENABLED,
  mailSenderKeyTrustStateSchema,
} from "@workspace/calendar-core";
import type { Query, QueryClient, QueryKey } from "@tanstack/react-query";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import {
  flattenMailboxMessagesCache,
  type MailboxMessagesCacheData,
  type MailboxMessagesInfiniteData,
} from "./mail-message-cache";
import { MAILBOX_MESSAGES_PAGE_SIZE } from "./mail-pagination";
import {
  restoreMailRuntime,
  toPersistedMailRuntime,
  type MailRuntime,
  type PersistedMailRuntime,
} from "./mail-runtime";
import type { MailDecryptResult } from "./mail-crypto";
import { listPreviewSnippet } from "./mail-preview";
import { classifyMessageEncryption } from "./message-security";
import type { JmapEmailMessage, LabelDef, MailAccountStatus } from "./types";
import { changesCachedMail } from "./unsaved-mail-work";

// Version 6: older snapshots lack the raw authentication results, the headers that show a masked address or the photos of decrypted copies.
export const MAIL_OFFLINE_SNAPSHOT_VERSION = 6;
const MAX_LISTS = 6;
const MAX_MESSAGES_PER_LIST = MAILBOX_MESSAGES_PAGE_SIZE;
const MAX_THREADS = 20;
const MAX_BODY_VALUE_CHARS = 16_000;
const MAX_DECRYPTED_CHARS = 64_000;
const MAX_DECRYPTED_TOTAL_CHARS = 1_500_000;
const MAX_PARTIAL_PREVIEW_CHARS = 500;

export type MailOfflineList = {
  mailboxId: string;
  total: number;
  messages: JmapEmailMessage[];
};

export type MailOfflineThread = {
  threadId: string;
  messages: JmapEmailMessage[];
};

export type MailOfflineDecrypted = {
  messageId: string;
  result: MailDecryptResult;
  /** Preview-only copy (too large or had attachment bytes); hydrated stale so it is decrypted again when shown. */
  partial: boolean;
};

export type MailOfflineSnapshot = {
  version: typeof MAIL_OFFLINE_SNAPSHOT_VERSION;
  userId: string;
  savedAt: number;
  /** JMAP Email state every saved list is at least as new as; background sync diffs from here. */
  emailState: string | null;
  account: MailAccountStatus;
  runtime: PersistedMailRuntime;
  lists: MailOfflineList[];
  threads: MailOfflineThread[];
  /** Decrypted bodies of saved messages only, so encrypted previews and readers render before the vault unlocks. */
  decrypted: MailOfflineDecrypted[];
  labels: LabelDef[] | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Shape guard for decrypted snapshots; AES-GCM already authenticates them, this rejects older formats. */
export function isMailOfflineSnapshot(
  value: unknown,
): value is MailOfflineSnapshot {
  if (!isRecord(value)) return false;
  return (
    value.version === MAIL_OFFLINE_SNAPSHOT_VERSION &&
    typeof value.userId === "string" &&
    typeof value.savedAt === "number" &&
    (value.emailState === null || typeof value.emailState === "string") &&
    isRecord(value.account) &&
    isRecord(value.runtime) &&
    isRecord(value.runtime.config) &&
    isRecord(value.runtime.session) &&
    Array.isArray(value.runtime.mailboxes) &&
    Array.isArray(value.lists) &&
    value.lists.every(
      (list) =>
        isRecord(list) &&
        typeof list.mailboxId === "string" &&
        Array.isArray(list.messages),
    ) &&
    Array.isArray(value.threads) &&
    Array.isArray(value.decrypted) &&
    value.decrypted.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry.messageId === "string" &&
        typeof entry.partial === "boolean" &&
        isRecord(entry.result) &&
        (entry.result.plaintext === null || typeof entry.result.plaintext === "string") &&
        (entry.result.senderKeyTrustState === undefined ||
          mailSenderKeyTrustStateSchema.safeParse(
            entry.result.senderKeyTrustState,
          ).success),
    ) &&
    (value.labels === null || Array.isArray(value.labels))
  );
}

/** `["mail", "messages", mailboxId]` only; search results and the null placeholder key are never saved. */
export function isMailboxListKey(key: QueryKey): boolean {
  return (
    key.length === 3 &&
    key[0] === "mail" &&
    key[1] === "messages" &&
    typeof key[2] === "string"
  );
}

function isThreadKey(key: QueryKey): boolean {
  return (
    key.length === 3 &&
    key[0] === "mail" &&
    key[1] === QUERY_KEYS.mailThreadsAll()[1] &&
    typeof key[2] === "string"
  );
}

/** Whether a cache change can alter what the snapshot would contain. */
export function isMailOfflineSnapshotKey(key: QueryKey): boolean {
  if (key[0] !== "mail") return false;
  return (
    key[1] === "account" ||
    key[1] === "runtime" ||
    key[1] === "labels" ||
    key[1] === "decrypted" ||
    key[1] === "message" ||
    isMailboxListKey(key) ||
    isThreadKey(key)
  );
}

/** Lists and threads also depend on fetch state and recency, even if their data is unchanged. */
export function subscribeToSnapshotChanges(
  client: QueryClient,
  syncState: () => string | null,
  schedule: () => void,
) {
  const seen = new WeakMap<Query, { data: unknown; state: string | null }>();
  return client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated") return;
    const { query, action } = event;
    if (!isMailOfflineSnapshotKey(query.queryKey)) return;
    if (action.type === "error" || action.type === "invalidate") seen.delete(query);
    if (action.type !== "success" && action.type !== "invalidate") return;
    if (action.type === "success" && !isMailboxListKey(query.queryKey) && !isThreadKey(query.queryKey)) {
      const previous = seen.get(query);
      const state = syncState();
      if (previous && previous.data === query.state.data && previous.state === state) return;
      seen.set(query, { data: query.state.data, state });
    }
    schedule();
  });
}

/** Row copies carry no `bodyValues` at all, and snapshot copies may have capped ones; neither can render a reader. */
export function hasIncompleteBody(message: JmapEmailMessage): boolean {
  return (
    !message.bodyValues ||
    Object.values(message.bodyValues).some(
      (value) => value.isTruncated === true,
    )
  );
}

/** Caps large plaintext bodies; readers refetch incomplete messages, and PGP ciphertext is kept whole so previews still decrypt. */
export function compactOfflineMessage(
  message: JmapEmailMessage,
): JmapEmailMessage {
  const bodyValues = message.bodyValues;
  if (!bodyValues || classifyMessageEncryption(message) !== "plain") {
    return message;
  }
  let changed = false;
  const compacted: typeof bodyValues = {};
  for (const [partId, value] of Object.entries(bodyValues)) {
    const text = value.value ?? "";
    if (text.length > MAX_BODY_VALUE_CHARS) {
      changed = true;
      compacted[partId] = {
        value: text.slice(0, MAX_BODY_VALUE_CHARS),
        isTruncated: true,
      };
    } else {
      compacted[partId] = value;
    }
  }
  return changed ? { ...message, bodyValues: compacted } : message;
}

/** Rows carry no body text; attach the bodies of messages already opened or prefetched so they still open offline. */
function withLoadedBody(
  queryClient: QueryClient,
  message: JmapEmailMessage,
): JmapEmailMessage {
  if (message.bodyValues) return compactOfflineMessage(message);
  const detail = queryClient.getQueryData<JmapEmailMessage | null>(
    QUERY_KEYS.mailMessage(message.id),
  );
  if (!detail?.bodyValues) return message;
  // The loaded copy also holds the headers a reply's sender is chosen from, which rows leave out.
  return compactOfflineMessage({ ...detail, ...message, bodyValues: detail.bodyValues });
}

function isReconciledQuery(query: Query): boolean {
  return (
    query.state.status === "success" &&
    !query.state.isInvalidated &&
    query.state.fetchStatus === "idle"
  );
}

function newestFirst(a: Query, b: Query): number {
  return b.state.dataUpdatedAt - a.state.dataUpdatedAt;
}

function listTotal(data: MailboxMessagesCacheData): number {
  return "pages" in data ? (data.pages[0]?.total ?? 0) : data.total;
}

function decryptedSize(result: MailDecryptResult): number {
  const invitations = (result.attachments ?? []).reduce(
    (total, { content }) => total + (typeof content === "string" ? content.length : 0),
    0,
  );
  return (result.plaintext?.length ?? 0) + (result.html?.length ?? 0) + invitations;
}

/** Decrypted attachment bytes do not survive JSON and are too large to keep; an invitation is text and stays. */
function hasAttachmentContent(result: MailDecryptResult): boolean {
  return (result.attachments ?? []).some(
    (attachment) => attachment.content != null && typeof attachment.content !== "string",
  );
}

/** Embedded pictures would push a readable body out of the snapshot; opening the message online reads them again. */
function withoutLargePictures(result: MailDecryptResult): MailDecryptResult {
  if (!result.html || decryptedSize(result) <= MAX_DECRYPTED_CHARS) return result;
  return { ...result, html: result.html.replace(/(\ssrc=")data:image\/[^"]*"/gi, '$1cid:offline"') };
}

/** Decrypted content for saved messages only, so removed mail never keeps a plaintext copy on disk. */
function captureDecrypted(
  queryClient: QueryClient,
  messages: JmapEmailMessage[],
): MailOfflineDecrypted[] {
  const seen = new Set<string>();
  const entries: MailOfflineDecrypted[] = [];
  let budget = MAX_DECRYPTED_TOTAL_CHARS;

  for (const message of messages) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    const state = queryClient.getQueryState<MailDecryptResult>(
      QUERY_KEYS.mailDecrypted(message.id),
    );
    const stored = state?.data;
    if (!state || !stored) continue;
    const result = withoutLargePictures(
      MAIL_KEY_CONTINUITY_ENABLED && state.status === "error"
        ? {
            ...stored,
            senderKeyTrustState: { kind: "unavailable", reason: "history" },
          }
        : stored,
    );

    const size = decryptedSize(result);
    // A cached preview stays partial until a successful decrypt replaces it, including after a failed refresh.
    const full =
      !result.offlinePreviewOnly &&
      size <= MAX_DECRYPTED_CHARS &&
      size <= budget &&
      !hasAttachmentContent(result);
    if (full) {
      budget -= size;
      entries.push({ messageId: message.id, result, partial: false });
      continue;
    }

    // An unencrypted body is in the saved message already, and a restored preview would take its place.
    if (message.bodyValues && classifyMessageEncryption(message) === "plain") continue;
    const preview = listPreviewSnippet(message, {
      text: result.plaintext,
      html: result.html,
      rawMimeFallback: result.rawMimeFallback,
    }).slice(0, MAX_PARTIAL_PREVIEW_CHARS);
    if (!preview) continue;
    entries.push({
      messageId: message.id,
      partial: true,
      result: {
        plaintext: preview,
        html: null,
        signatureVerificationState: result.signatureVerificationState,
        senderKeyTrustState: result.senderKeyTrustState,
        hasVerifiedSignature: result.hasVerifiedSignature,
      },
    });
  }
  return entries;
}

/** Builds the snapshot from what the screens already loaded; null until a provisioned mailbox is connected. */
export function captureMailOfflineSnapshot(
  queryClient: QueryClient,
  input: { userId: string; emailState: string | null; now?: number },
): MailOfflineSnapshot | null {
  const account = queryClient.getQueryData<MailAccountStatus>(
    QUERY_KEYS.mailAccount(),
  );
  const runtime = queryClient.getQueryData<MailRuntime>(
    QUERY_KEYS.mailRuntime(),
  );
  if (!account?.provisioned || !runtime) return null;

  const cache = queryClient.getQueryCache();
  const listQueries = cache
    .findAll({ queryKey: QUERY_KEYS.mailMessagesAll() })
    .filter(
      (query) => isMailboxListKey(query.queryKey) && query.state.data != null,
    )
    .sort(newestFirst)
    .slice(0, MAX_LISTS);
  const lists = listQueries.map((query): MailOfflineList => {
    const data = query.state.data as MailboxMessagesCacheData;
    return {
      mailboxId: query.queryKey[2] as string,
      total: listTotal(data),
      messages: flattenMailboxMessagesCache(data)
        .slice(0, MAX_MESSAGES_PER_LIST)
        .map((entry) => withLoadedBody(queryClient, entry)),
    };
  });

  // Only threads of saved rows matter on launch; threads prefetched for older rows would crowd them out.
  const listThreadIds = new Set(
    lists.flatMap((list) => list.messages.map((entry) => entry.threadId)),
  );
  const threadQueries = cache
    .findAll({ queryKey: QUERY_KEYS.mailThreadsAll() })
    .filter(
      (query) =>
        isThreadKey(query.queryKey) &&
        query.state.data != null &&
        listThreadIds.has(query.queryKey[2] as string),
    )
    .sort(newestFirst)
    .slice(0, MAX_THREADS);
  const threads = threadQueries.map((query): MailOfflineThread => ({
    threadId: query.queryKey[2] as string,
    messages: (query.state.data as JmapEmailMessage[]).map((entry) =>
      withLoadedBody(queryClient, entry),
    ),
  }));

  const decrypted = captureDecrypted(queryClient, [
    ...lists.flatMap((list) => list.messages),
    ...threads.flatMap((thread) => thread.messages),
  ]);

  return {
    version: MAIL_OFFLINE_SNAPSHOT_VERSION,
    userId: input.userId,
    savedAt: input.now ?? Date.now(),
    // Retain stale mail for offline use, but never claim it already includes the latest server changes.
    emailState:
      queryClient.isMutating({ predicate: changesCachedMail }) === 0 &&
      [...listQueries, ...threadQueries].every(isReconciledQuery)
        ? input.emailState
        : null,
    account,
    runtime: toPersistedMailRuntime(runtime),
    lists,
    threads,
    decrypted,
    labels:
      queryClient.getQueryData<LabelDef[]>(QUERY_KEYS.mailLabels()) ?? null,
  };
}

/** Seeds the query cache so the mailbox renders before any network call; never overwrites live data. */
export function hydrateMailOfflineSnapshot(
  queryClient: QueryClient,
  snapshot: MailOfflineSnapshot,
  now = Date.now(),
): void {
  const seed = (key: QueryKey, data: unknown, updatedAt: number) => {
    if (queryClient.getQueryData(key) !== undefined) return;
    queryClient.setQueryData(key, data, { updatedAt });
  };

  // Account and runtime keep their saved age so their normal stale times refresh them in the background.
  seed(QUERY_KEYS.mailAccount(), snapshot.account, snapshot.savedAt);
  seed(QUERY_KEYS.mailConfig(), snapshot.runtime.config, snapshot.savedAt);
  seed(
    QUERY_KEYS.mailRuntime(),
    restoreMailRuntime(snapshot.runtime),
    snapshot.savedAt,
  );

  // Only a reconciled snapshot can rely on Email/changes instead of a full refetch.
  const listUpdatedAt = snapshot.emailState === null ? 0 : now;
  for (const list of snapshot.lists) {
    const data: MailboxMessagesInfiniteData = {
      pages: [{ messages: list.messages, total: list.total, position: 0 }],
      pageParams: [0],
    };
    seed(QUERY_KEYS.mailMessages(list.mailboxId), data, listUpdatedAt);
  }
  for (const thread of snapshot.threads) {
    seed(
      QUERY_KEYS.mailThread(thread.threadId),
      thread.messages,
      listUpdatedAt,
    );
  }

  // Fresh list rows omit bodies; keep restored reader data when a background list refresh replaces them.
  for (const message of [
    ...snapshot.lists.flatMap((list) => list.messages),
    ...snapshot.threads.flatMap((thread) => thread.messages),
  ]) {
    if (!hasIncompleteBody(message)) {
      seed(QUERY_KEYS.mailMessage(message.id), message, listUpdatedAt);
    }
  }

  // Labels keep their saved age; the session refreshes them once the vault unlocks.
  if (snapshot.labels) {
    seed(QUERY_KEYS.mailLabels(), snapshot.labels, snapshot.savedAt);
  }

  // Keep the immutable body, but restored sender history needs a current check when the reader opens.
  for (const entry of snapshot.decrypted) {
    const key = QUERY_KEYS.mailDecrypted(entry.messageId);
    if (queryClient.getQueryData(key) !== undefined) continue;
    const body: MailDecryptResult = entry.partial
      ? { ...entry.result, offlinePreviewOnly: true }
      : entry.result;
    const result: MailDecryptResult = MAIL_KEY_CONTINUITY_ENABLED
      ? {
          ...body,
          senderKeyTrustState: { kind: "unavailable", reason: "history" },
        }
      : body;
    queryClient.setQueryData(key, result, {
      updatedAt: MAIL_KEY_CONTINUITY_ENABLED ? 0 : now,
    });
    if (entry.partial) {
      void queryClient.invalidateQueries({
        queryKey: key,
        exact: true,
        refetchType: "none",
      });
    }
  }
}
