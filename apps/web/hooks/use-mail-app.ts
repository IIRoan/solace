"use client";

import type { MailReadState, MailSenderKeyTrustState } from "@workspace/calendar-core";

import { getMailDraftSizeError, getMailReadLimitNotice, limitMailDisplayContent } from "@workspace/calendar-core/mail-mime-limits";

import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useState,
  useRef,
  useSyncExternalStore,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  describeMailDelete,
  isOnConnectionCard,
  mailErrorMessage,
  onServiceRecovered,
  UntrustedMailDomainError,
  createMailSendRecovery,
  createMailSendSessionId,
  createMailSendScopeLifetime,
  discardMailSendAttempt,
  hasUnansweredMailSend,
  isMailSendScopeOpen,
  isUnconfirmedMailSend,
  UNKNOWN_SUBMISSION_WITHOUT_DRAFT,
  EarlierVersionSentError,
  refusedRecipientsNotice,
  type MailSendHold,
  type SentJmapMessage,
  completeMailSendAttempt,
  getConversationForMessage,
  collectOwnMailAddresses,
  mailSignerAddress,
  resolveMailSignerReview,
  mailOriginalBlobId,
  hasMailMimeSignature,
  parsedAddressesToEmails,
  pickOutgoingAttachmentFiles,
  capIdentitiesForPicker,
  findMailSender,
  resolveMailServerPolicy,
  validateComposeRecipients,
  prepareOutgoingAttachments,
  uploadPlaintextMailAttachments,
  runTasksWithConcurrencyLimit,
  validateUploadedAttachmentSet,
  validateMailboxCreate,
  validateMailboxName,
  resolveMailboxMessagesPageSize,
  isAutomatedMailAddress,
  isCurrentUserMailAddress,
  shouldEncryptOutgoingMail,
  isMailSendHeld,
  remainingMailSendHold,
  resolveMailSendHold,
  resolveTimezone,
  isMailAccountEncryptedAtRest,
  resolveMailReadState,
  type JmapAttachmentInput,
  type OutgoingMimeAttachment,
  mailTextPreview,
  resolveAttachmentPreviewKind,
  appendMailboxMessages,
  formatQuotedMailDate,
  prefixSubject,
  buildReplyContext,
  isUneditableDraft,
  quotableText,
  quotedMailBodies,
  type QuotedDateOptions,
  mergeMailboxRefresh,
  hasComposeHtmlBody,
  resolveOutgoingComposeBodies,
  htmlHasUnhydratedInlinePlaceholders,
  mailFoldersKey,
} from "@workspace/calendar-core";
import { noteMailFiles } from "@workspace/calendar-client/use-mail-files";
import { useSettings } from "@/hooks/use-settings";
import { useUserTimeFormat } from "@/hooks/use-user-time-format";
import { toast } from "@workspace/ui/lib/toast";
import { createLogger } from "@workspace/logger";
import { useSession } from "@/lib/auth-client";
import { signOutAndClearLocalState } from "@/lib/auth-local-state";
import {
  beginAuthNavigation,
  completeAuthNavigation,
  isAuthNavigationPending,
} from "@/lib/auth-navigation";
import { useSmoothRouter } from "@/hooks/use-smooth-router";
import { useMailRealtime } from "@/hooks/use-mail-realtime";
import { useMailKeywordReconciliation } from "@/hooks/use-mail-keyword-reconciliation";
import { useMailMoves, type MailMoveTarget } from "@/hooks/use-mail-moves";
import { useRecentContacts } from "@/hooks/use-recent-contacts";
import { beginOutgoing, hasOutgoingWork, openOutgoingDraft, recoverOutgoing } from "@/lib/mail/web-outgoing";
import { useUnsavedWorkCheck } from "@/hooks/use-unsaved-work";
import { useSimpleLoginAliasAction } from "@/hooks/use-simplelogin-alias-action";
import { useMailUnsubscribeAction } from "@/hooks/use-mail-unsubscribe-action";
import {
  getActiveE2eeSession,
  subscribeActiveE2eeSession,
} from "@/lib/e2ee-session";
import { resolveAvatarUrl } from "@/lib/profile-picture";
import { bootstrapMailboxForAccount } from "@/lib/mail/account-bootstrap";
import { mailDemoApiService } from "@/lib/mail/api-service";
import { createMailOAuthTokenManager } from "@/lib/mail/oauth-client";
import {
  clearMailOpenPrefetch,
  ensureMailOpenPrefetch,
} from "@/lib/mail/mail-open-prefetch";
import { deleteStoredDerivedVaultKey } from "@/lib/mail/derived-vault-key-storage";
import { readFolders, readMailSync, type MailChanges, type MailSyncStates } from "@/lib/mail/mail-sync";
import {
  loadMailVaultBackup,
  openMailVaultBackup,
  previousPrivateKeysArmored,
  saveMailVaultLabels,
} from "@/lib/mail/mail-vault-session";
import {
  getPrimaryMailAccountId,
  StalwartJmapClient,
} from "@/lib/mail/jmap-client";
import {
  fetchMailMessageById,
  findCachedMailMessage,
  mergeMessageIntoMailboxCaches,
  prefetchMailMessageBodies,
  seedMailMessageCache,
} from "@/lib/mail/mail-message-query";
import {
  mergeMailMessage,
  mergeMailMessagePreservingKeywords,
  messageHasLoadedBody,
} from "@workspace/calendar-core";
import {
  findInboxMailbox,
  findSpamMailbox,
  getMailboxDisplayName,
  isSpamMailboxRole,
  isTrashMailboxRole,
} from "@/lib/mail/mail-mailbox-roles";
import { mailQueryKeys, type MailMailboxMessagesCache } from "@/lib/mail/mail-query-keys";
import { getMailComposeBridge, settleComposeDraftSave, trackComposeSend } from "@/components/mail/mail-compose-bridge";
import type { ComposeDraft } from "@/components/mail/mail-compose-types";
import { assertMailVerificationContext, captureMailVerificationContext, resolveMailSenderVerification } from "@/lib/mail/mail-sender-verification";
import { decryptMessageForCompose } from "@/lib/mail/decrypt-message-for-compose";
import { useReadableMailParts } from "@/hooks/use-readable-mail-parts";
import { useConversationDecryptedPreviews } from "@/hooks/use-conversation-decrypted-previews";
import { replaceSavedDraftInMailboxList } from "@/lib/mail/compose-draft-cache";
import { getDraftsMailboxId } from "@/lib/mail/draft-utils";
import { mergeRefreshedIntoCurrentMessages, sortMessagesByReceivedAt } from "@/lib/mail/mail-list-merge";
import {
  readMailListSettings,
  MARK_AS_READ_DELAY_MS,
} from "@/lib/mail/mail-list-settings";
import { rewriteComposeInlineImages } from "@/lib/mail/compose-editor-utils";
import {
  readBlobAsDataUrl,
  registerComposeInlineImage,
  waitForQuotedInlineImageHydration,
} from "@/lib/mail/compose-inline-images";
import type { InlineImageUpload } from "@/components/mail/rich-text-editor";
import { readMailComposeSettings } from "@/lib/mail/compose-settings";
import { resolveQuickReply } from "@/lib/mail/quick-reply";
import { hasUnsentQuickReply } from "@/lib/mail/quick-reply-drafts";
import { getEmbeddedImagesSizeError, hasDecryptedFile, selfCopyWithEmbeddedImages } from "@workspace/calendar-core";
import { announceHeldSend } from "@/lib/mail/held-send-toast";
import { prepareOutgoingImageFiles } from "@/lib/mail/strip-image-metadata";
import { MAILBOX_MESSAGES_PAGE_SIZE } from "@/lib/mail/mail-pagination";
import {
  classifyMessageEncryption,
  extractMessageBodies,
  extractPgpMimeCiphertextBlobId,
  resolveInlinePgpArmoredCiphertext,
} from "@/lib/mail/message-security";
import { mailCryptoWorkerClient } from "@/lib/mail/worker-client";
import type {
  JmapEmailMessage,
  JmapMailbox,
  JmapSession,
  LabelDef,
  MailAttachment,
  MailDemoConfig,
  MailSignatureVerificationState,
} from "@/lib/mail/types";
import {
  buildAttachmentPreviewBlob,
  createAttachmentBlobLoader,
  buildTextAttachmentPreview,
  describeSubmittedMessage,
  resolveOutgoingMessageBody,
  resolveSignatureVerificationState,
  getPrimaryMailboxId,
  messageBelongsToMailbox,
  listedDecryptedAttachments,
  createOptimisticReplyMessage,
  mergeMailboxes,
  mergeMessagesForMailbox,
  mergeConversationSourceMessages,
  withMessageKeywords,
  patchMessagesKeywords,
  messagesLikelyMatch,
  type ActiveMailboxState,
  type MailAttachmentPreviewState,
  type MailAttachmentHoverPreview,
} from "@/lib/mail/mail-app-helpers";
import { resealSavedMailKeys } from "@/lib/mail/mail-trust";

export type { ActiveMailboxState } from "@/lib/mail/mail-app-helpers";

/** The message the reader opens when a remove takes away the open one; absent or `null` closes it. */
type MailAdvanceOptions = { advanceTo?: string | null };
/** Archiving and reporting spam are moves that say so in their own words. */
type MailMoveOptions = MailAdvanceOptions & { wording?: Pick<MailMoveTarget, "done" | "failed"> };

const log = createLogger("mail-app");

function bumpAutoReadNonce(
  nonces: Map<string, number>,
  messageId: string,
): number {
  const next = (nonces.get(messageId) ?? 0) + 1;
  nonces.set(messageId, next);
  return next;
}

/** The start of a list, as the server gave it. */
const listFromPage = ({ messages, hasMore }: { messages: JmapEmailMessage[]; hasMore: boolean }): MailMailboxMessagesCache => ({
  messages,
  hasMore,
  loadedTo: messages.at(-1),
});

/** The rows that came with pages; behind an older one that was opened or synced, the next page would skip what lies between. */
function loadedRows({ messages, loadedTo }: MailMailboxMessagesCache): JmapEmailMessage[] {
  if (!loadedTo) return messages;
  const end = messages.findIndex(({ id }) => id === loadedTo.id);
  if (end >= 0) return messages.slice(0, end + 1);
  return messages.filter(({ receivedAt }) => (receivedAt ?? "") > (loadedTo.receivedAt ?? ""));
}

/** Rechecks a mailbox page held in memory by its flags and downloads only the messages it does not hold; with none held it loads the first page. */
async function refreshHeldMailboxPage(
  client: StalwartJmapClient,
  session: JmapSession,
  mailboxId: string,
  held: MailMailboxMessagesCache | undefined,
  limit: number,
): Promise<MailMailboxMessagesCache> {
  if (!held) return listFromPage(await client.getMailboxMessages(session, mailboxId, { limit, position: 0 }));
  const { flags, hasMore } = await client.getMailboxMessageFlags(session, mailboxId, {
    limit: Math.max(limit, held.messages.length),
  });
  const heldById = new Map(held.messages.map((message) => [message.id, message]));
  const fetched = await client.getMessagesByIds(
    session,
    flags.filter((entry) => !heldById.has(entry.id)).map((entry) => entry.id),
    { includeBodies: false },
  );
  return listFromPage({ messages: mergeMailboxRefresh(flags, heldById, fetched), hasMore });
}

/** The open conversation, or just the selected message while it has no loaded thread. */
function conversationOrMessage(
  conversation: JmapEmailMessage[],
  message: JmapEmailMessage | null,
): JmapEmailMessage[] {
  return conversation.length > 0 || !message ? conversation : [message];
}

/** The pinned domain a send decides encryption with; without the mail config nothing is sent. */
function sendingMailDomain(config: MailDemoConfig | null): string {
  if (!config) throw new Error("Your mailbox is not ready to send messages yet.");
  return config.defaultDomain;
}

/** Thread caches also hold messages from other folders, so keyword and body changes are applied to every cached thread. */
function patchThreadCaches(
  queryClient: ReturnType<typeof useQueryClient>,
  update: (messages: JmapEmailMessage[]) => JmapEmailMessage[],
) {
  queryClient.setQueriesData<JmapEmailMessage[]>(
    { queryKey: mailQueryKeys.threads() },
    (current) => (current ? update(current) : current),
  );
}

/** A thread's messages, keeping bodies opened earlier since the thread fetch carries only metadata. */
async function fetchThreadMessages(
  queryClient: ReturnType<typeof useQueryClient>,
  mailbox: { client: StalwartJmapClient; session: JmapSession },
  threadId: string,
) {
  const fetched = await mailbox.client.getThreadMessages(mailbox.session, threadId);
  return fetched.map((message) => {
    const known = findCachedMailMessage(queryClient, message.id);
    return known ? mergeMailMessage(known, message) : message;
  });
}

const SYNC_LIMIT_MS = 30_000;

/** Fails a sync whose request hangs, so the next one can run; what the late one still reads is dropped. */
function withinSyncLimit(sync: (signal: AbortSignal) => Promise<void>): Promise<void> {
  const signal = AbortSignal.timeout(SYNC_LIMIT_MS);
  const expired = new Promise<never>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  return Promise.race([sync(signal), expired]);
}

const EMPTY_THREAD_MESSAGES: JmapEmailMessage[] = [];
const SENT_THREAD_PREFETCH_LIMIT = 50;

const MAIL_NOT_READY = "Mail is not ready yet.";

const PROTECTED_ROLES = new Set([
  "inbox",
  "sent",
  "drafts",
  "trash",
  "junk",
  "spam",
]);

/** Stays until it is closed: no bounce follows, and the confirmation shown over it passes. */
function announceRefusedRecipients({ refusedRecipients }: Pick<SentJmapMessage, "refusedRecipients">): void {
  if (refusedRecipients) toast.error(refusedRecipientsNotice(refusedRecipients), { duration: Infinity });
}

export function useMailApp() {
  const { data: session, isPending: isSessionPending } = useSession();
  const router = useSmoothRouter();
  const queryClient = useQueryClient();
  const { recordUsage } = useRecentContacts();
  const { settings } = useSettings();
  const timeFormat = useUserTimeFormat();
  const quoteDateOptions: QuotedDateOptions = {
    timeFormat,
    timezone: settings?.timezone,
  };

  const [isBusy, setIsBusy] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);
  const [loginPassword, setLoginPassword] = useState("");
  const [loadedMailbox, setActiveMailbox] = useState<ActiveMailboxState | null>(
    null,
  );
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(
    null,
  );
  const [selectedConversationMessageId, setSelectedConversationMessageId] =
    useState<string | null>(null);
  const [listThreadRelatedMessages, setListThreadRelatedMessages] = useState<
    JmapEmailMessage[]
  >([]);
  const threadPrefetchedMailboxRef = useRef<string | null>(null);
  const [optimisticConversationMessages, setOptimisticConversationMessages] =
    useState<JmapEmailMessage[]>([]);
  const [isMessageBodyLoading, setIsMessageBodyLoading] = useState(false);
  const [bodySettledFor, setBodySettledFor] = useState<string | null>(null);
  const [bodyFailedFor, setBodyFailedFor] = useState<string | null>(null);
  const [bodyLoadAttempt, setBodyLoadAttempt] = useState(0);
  const [sourceFailedFor, setSourceFailedFor] = useState<string | null>(null);
  const [sourceAttempt, setSourceAttempt] = useState(0);
  const failedBodyRef = useRef<string | null>(null);
  const [signInFailed, setSignInFailed] = useState(false);
  const [selectedMessagePlaintext, setSelectedMessagePlaintext] = useState<
    string | null
  >(null);
  const [signerRevision, setSignerRevision] = useState(0);
  const [selectedMessageRead, setSelectedMessageRead] = useState<{
    messageId: string;
    state: MailReadState;
    reviewSigner?: () => Promise<boolean>;
  } | null>(null);
  const [
    selectedMessageSignatureVerificationState,
    setSelectedMessageSignatureVerificationState,
  ] = useState<MailSignatureVerificationState>("not_signed");
  const [selectedMessageSenderKeyTrustState, setSelectedMessageSenderKeyTrustState] = useState<MailSenderKeyTrustState | undefined>(undefined);
  const [selectedMessageDecryptError, setSelectedMessageDecryptError] =
    useState<string | null>(null);
  const [selectedMessageIsDecrypting, setSelectedMessageIsDecrypting] =
    useState(false);
  const [selectedMessageDecryptedHtml, setSelectedMessageDecryptedHtml] =
    useState<string | null>(null);
  const [
    selectedMessageDecryptedAttachments,
    setSelectedMessageDecryptedAttachments,
  ] = useState<MailAttachment[] | null>(null);
  const [attachmentPreview, setAttachmentPreview] =
    useState<MailAttachmentPreviewState | null>(null);
  const attachmentPreviewUrlRef = useRef<string | null>(null);
  const [loadAttachmentBlob] = useState(createAttachmentBlobLoader);
  const attachmentHoverPreviewCacheRef = useRef(new Map<MailAttachment, MailAttachmentHoverPreview>());
  const attachmentHoverPreviewUrlsRef = useRef<Set<string>>(new Set());
  const activeMailboxRef = useRef<ActiveMailboxState | null>(null);
  const mailMoves = useMailMoves({
    loadedMailbox,
    activeMailboxRef,
    setActiveMailbox,
    setSelectedMessageId,
  });
  const { activeMailbox } = mailMoves;
  const syncQueueRef = useRef<{ last: Promise<void>; waiting: Promise<void> | null }>({ last: Promise.resolve(), waiting: null });
  /** How far this window has read; a mailbox opened again starts over. */
  const syncedRef = useRef<{ session: ActiveMailboxState["session"]; states: MailSyncStates } | null>(null);
  const keywordReconciliation = useMailKeywordReconciliation({
    accountId: activeMailbox
      ? getPrimaryMailAccountId(activeMailbox.session)
      : null,
    activeMailboxRef,
    setActiveMailbox,
  });
  const trackAutoReadWrite = useEffectEvent(
    (enabled: boolean, messageId: string, write: () => Promise<void>) =>
      keywordReconciliation.trackWrite(
        [{ messageId, keyword: "$seen", enabled }],
        write,
      ),
  );
  const composeSendInFlightRef = useRef(false);
  /** The draft clicked last, and the compose session it may open in. */
  const openingDraftRef = useRef<{ composeSessionId: string } | null>(null);
  const quickReplySendInFlightRef = useRef(false);
  const quickReplyScopeRef = useRef<{ messageId: string; scope: string } | null>(null);
  const [quickReplyLifetime] = useState(createMailSendScopeLifetime);
  useEffect(() => quickReplyLifetime.activate(() => quickReplyScopeRef.current?.scope ?? null), [quickReplyLifetime]);
  /** Message the user explicitly marked unread while it remains open. */
  const manualUnreadWhileOpenRef = useRef<string | null>(null);
  /** Bumped to cancel pending/in-flight auto-read for a message. */
  const autoReadNonceRef = useRef<Map<string, number>>(new Map());
  const hasAttemptedAutoOpenRef = useRef(false);
  const mailboxOpenAttemptRef = useRef<{ session: NonNullable<ReturnType<typeof getActiveE2eeSession>> } | null>(null);
  const [attemptedMailboxOpenEpoch, setAttemptedMailboxOpenEpoch] = useState<
    string | null
  >(null);
  const recordedContactMessageRef = useRef<string | null>(null);
  const [isPaletteOpen, setIsPaletteOpen] = useState(false);
  const encryptionSession = useSyncExternalStore(
    subscribeActiveE2eeSession,
    getActiveE2eeSession,
    () => null,
  );
  const encryptionUnlocked = Boolean(
    encryptionSession && encryptionSession.userId === session?.user?.id,
  );
  const accountEmail = session?.user?.email?.trim().toLowerCase() ?? "";
  const accountDisplayName = session?.user?.name?.trim() ?? "";
  const accountUserId = session?.user?.id?.trim() ?? "";

  const { data: config = null, error: configError, refetch: refetchConfig } = useQuery({
    queryKey: mailQueryKeys.config(),
    queryFn: () => mailDemoApiService.getConfig(),
    staleTime: 10 * 60 * 1000,
  });

  const accountStatusEnabled = Boolean(accountEmail && accountUserId);
  const {
    data: mailboxStatus = null,
    isLoading: isMailboxStatusLoadingQuery,
    error: mailboxStatusError,
    refetch: refetchMailboxStatus,
  } = useQuery({
    queryKey: mailQueryKeys.accountStatus(accountUserId || "anon"),
    queryFn: () => mailDemoApiService.getAccountStatus(),
    enabled: accountStatusEnabled,
    staleTime: 60 * 1000,
  });
  const isMailboxStatusLoading =
    isMailboxStatusLoadingQuery && accountStatusEnabled;

  const mailboxEmail = mailboxStatus?.email ?? accountEmail;
  const mailboxOpenEpoch = `${accountUserId}:${mailboxStatus?.provisioned ? "1" : "0"}:${encryptionUnlocked ? "1" : "0"}`;
  const hasAttemptedMailboxOpen =
    attemptedMailboxOpenEpoch === mailboxOpenEpoch;

  // A layout effect, so the mail view's effects (children, which run first) see the mailbox, e.g. when a link opens a message.
  useLayoutEffect(() => {
    activeMailboxRef.current = activeMailbox;
  }, [activeMailbox]);

  const hasSession = Boolean(session?.user);
  const redirectToLogin = useEffectEvent(() => {
    if (isAuthNavigationPending()) return;
    const currentPath =
      typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}`
        : "/mail";
    router.startRouteTransition({ messageContext: "AUTH_FLOW" });
    completeAuthNavigation(`/login?next=${encodeURIComponent(currentPath)}`);
  });

  useEffect(() => {
    if (!isSessionPending && !hasSession) {
      redirectToLogin();
    }
  }, [isSessionPending, hasSession]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setIsPaletteOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (configError) {
      log.error("Failed to load mail config", configError);
      toast.error(
        configError instanceof UntrustedMailDomainError
          ? configError.message
          : "Could not load the mail configuration.",
      );
    }
  }, [configError]);

  useEffect(() => {
    if (mailboxStatusError) {
      log.error("Failed to load mailbox status", mailboxStatusError);
      toast.error(
        mailErrorMessage(mailboxStatusError, "Could not load mailbox status."),
      );
    }
  }, [mailboxStatusError]);

  useEffect(() => {
    if (!accountStatusEnabled) {
      queueMicrotask(() => setActiveMailbox(null));
    }
  }, [accountStatusEnabled]);

  useEffect(() => {
    hasAttemptedAutoOpenRef.current = false;
  }, [accountUserId, mailboxStatus?.provisioned]);

  // The vault secret is sealed to the account key, so a mailbox that could not open retries once the keys unlock.
  useEffect(() => {
    if (encryptionUnlocked && !activeMailbox && !loginPassword) {
      hasAttemptedAutoOpenRef.current = false;
    }
  }, [activeMailbox, encryptionUnlocked, loginPassword]);

  useEffect(() => {
    if (encryptionUnlocked && accountUserId) mailCryptoWorkerClient.warm();
  }, [accountUserId, encryptionUnlocked]);

  // Token issuance requires the account keys to be unlocked, including after a page reload.
  useEffect(() => {
    if (!encryptionUnlocked || isSessionPending || !session?.user?.id || !config) {
      return;
    }
    ensureMailOpenPrefetch({
      userId: session.user.id,
      config,
    });
  }, [config, encryptionUnlocked, isSessionPending, session?.user?.id]);

  const selectedMailboxMessage = selectedMessageId
    ? (activeMailbox?.messages.find((m) => m.id === selectedMessageId) ??
      listThreadRelatedMessages.find((m) => m.id === selectedMessageId) ??
      findCachedMailMessage(queryClient, selectedMessageId) ??
      null)
    : null;
  const selectedThreadId = selectedMailboxMessage?.threadId ?? null;
  // The open thread shares the list's cache, so a conversation seen before opens at once while it refreshes.
  const conversationThreadQuery = useQuery({
    queryKey: mailQueryKeys.threadMessages(selectedThreadId ?? ""),
    queryFn: () =>
      activeMailbox && selectedThreadId
        ? fetchThreadMessages(queryClient, activeMailbox, selectedThreadId)
        : EMPTY_THREAD_MESSAGES,
    enabled: Boolean(activeMailbox && selectedThreadId),
    staleTime: 0,
    retry: false,
  });
  const relatedConversationMessages = conversationThreadQuery.data ?? EMPTY_THREAD_MESSAGES;
  const serverConversationMessages = mergeConversationSourceMessages(
    activeMailbox?.messages ?? [],
    relatedConversationMessages,
  );
  const conversationSourceMessages = mergeConversationSourceMessages(
    serverConversationMessages,
    optimisticConversationMessages.filter(
      (optimisticMessage) =>
        !serverConversationMessages.some((serverMessage) =>
          messagesLikelyMatch(serverMessage, optimisticMessage),
        ),
    ),
  );
  const anchoredConversation = getConversationForMessage(
    conversationSourceMessages,
    selectedConversationMessageId ?? selectedMessageId,
  );
  const selectedConversationMessages = conversationOrMessage(
    anchoredConversation,
    selectedMailboxMessage,
  );
  const openedConversationMessage = selectedConversationMessages.find(
    (message) => message.id === (selectedConversationMessageId ?? selectedMessageId),
  );
  // The conversation may hold the text a list row lacks; the row knows the current folder and flags.
  const selectedMessage =
    openedConversationMessage && selectedMailboxMessage?.id === openedConversationMessage.id
      ? mergeMailMessage(openedConversationMessage, selectedMailboxMessage)
      : (openedConversationMessage ?? selectedMailboxMessage);
  /** The message on screen, which is the picked one inside a conversation; a move from the reader takes this one. */
  const openMessageId = selectedMessage?.id ?? selectedMessageId;
  useEffect(() => {
    const reply = quickReplyScopeRef.current;
    if (reply && reply.messageId !== selectedMessage?.id) {
      discardMailSendAttempt(reply.scope);
      quickReplyScopeRef.current = null;
    }
  }, [selectedMessage?.id]);

  const selectedMessageBodyLoaded = selectedMessage
    ? messageHasLoadedBody(selectedMessage)
    : false;
  const clearDecryptedMessage = () => {
    setSelectedMessagePlaintext(null);
    setSelectedMessageRead(null);
    setSelectedMessageDecryptedHtml(null);
    setSelectedMessageDecryptedAttachments(null);
    setSelectedMessageSignatureVerificationState("not_signed");
    setSelectedMessageSenderKeyTrustState(undefined);
    setSelectedMessageDecryptError(null);
    setSelectedMessageIsDecrypting(false);
  };
  // Decrypted text belongs to the message it came from, so it never outlives that message's turn in the reader.
  const [decryptedForId, setDecryptedForId] = useState<string | null>(null);
  if (decryptedForId !== (selectedMessage?.id ?? null)) {
    setDecryptedForId(selectedMessage?.id ?? null);
    clearDecryptedMessage();
  }

  useEffect(() => {
    const mailbox = activeMailboxRef.current;
    const sender = selectedMessage?.from?.[0];
    if (!mailbox || !selectedMessage || !sender?.email) {
      return;
    }
    if (
      isCurrentUserMailAddress(sender.email, mailbox.email) ||
      isAutomatedMailAddress(sender.email)
    ) {
      return;
    }

    const recordKey = `${selectedMessage.id}:${sender.email}`;
    if (recordedContactMessageRef.current === recordKey) {
      return;
    }
    recordedContactMessageRef.current = recordKey;
    recordUsage([{ email: sender.email, displayName: sender.name ?? undefined }], "mail");
  }, [recordUsage, selectedMessage]);

  const handleSelectMessageId = (messageId: string | null) => {
    const reply = quickReplyScopeRef.current;
    if (reply && reply.messageId !== messageId) {
      discardMailSendAttempt(reply.scope);
      quickReplyScopeRef.current = null;
    }
    setSelectedMessageId(messageId);
    setSelectedConversationMessageId(null);
  };

  const openMessageById = async (
    messageId: string,
    hint?: JmapEmailMessage,
  ) => {
    const mb = activeMailboxRef.current;
    if (!mb) return;

    if (mb.messages.some((message) => message.id === messageId)) {
      handleSelectMessageId(messageId);
      return;
    }

    const cached =
      hint ??
      findCachedMailMessage(queryClient, messageId) ??
      mb.messages.find((message) => message.id === messageId);
    if (cached) {
      setActiveMailbox((current) => {
        if (!current) return current;
        if (current.messages.some((message) => message.id === cached.id)) {
          return current;
        }
        if (!messageBelongsToMailbox(cached, current.selectedMailboxId)) {
          return current;
        }
        return {
          ...current,
          messages: sortMessagesByReceivedAt(
            mergeConversationSourceMessages(current.messages, [cached]),
          ),
        };
      });
      handleSelectMessageId(cached.id);
      return;
    }

    try {
      const message = await fetchMailMessageById(queryClient, {
        client: mb.client,
        session: mb.session,
        messageId,
      });

      mergeMessageIntoMailboxCaches(queryClient, message);
      setActiveMailbox((current) => {
        if (!current) return current;
        if (current.messages.some((entry) => entry.id === message.id)) {
          return current;
        }
        if (!messageBelongsToMailbox(message, current.selectedMailboxId)) {
          return current;
        }
        return {
          ...current,
          messages: sortMessagesByReceivedAt(
            mergeConversationSourceMessages(current.messages, [message]),
          ),
        };
      });
      handleSelectMessageId(message.id);
    } catch (error) {
      log.error("Failed to open message by id", error);
      toast.error(mailErrorMessage(error, "Could not open that message."));
    }
  };

  const handleSelectConversationMessageId = (messageId: string) => {
    const reply = quickReplyScopeRef.current;
    if (reply && reply.messageId !== messageId) {
      discardMailSendAttempt(reply.scope);
      quickReplyScopeRef.current = null;
    }
    setSelectedConversationMessageId(messageId);
  };

  const appendConversationMessage = (message: JmapEmailMessage) => {
    setOptimisticConversationMessages((current) =>
      mergeConversationSourceMessages(current, [message]),
    );
  };

  const loadConversationThread = (threadId: string) => {
    queryClient
      .invalidateQueries({ queryKey: mailQueryKeys.threadMessages(threadId) })
      .catch((error: unknown) => log.warn("Failed to load thread messages", error));
  };

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setSelectedConversationMessageId(null);
      setOptimisticConversationMessages([]);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedMessageId]);

  useEffect(() => {
    if (
      selectedConversationMessageId &&
      !selectedConversationMessages.some(
        (message) => message.id === selectedConversationMessageId,
      )
    ) {
      let cancelled = false;
      queueMicrotask(() => {
        if (!cancelled) {
          setSelectedConversationMessageId(null);
        }
      });
      return () => {
        cancelled = true;
      };
    }
  }, [selectedConversationMessageId, selectedConversationMessages]);

  const applyLoadedMessage = useEffectEvent((message: JmapEmailMessage) => {
    const mergeBody = (
      existing: JmapEmailMessage,
      incoming: JmapEmailMessage,
    ) => mergeMailMessagePreservingKeywords(existing, incoming);

    const existingCached = findCachedMailMessage(queryClient, message.id);
    const forCache = existingCached
      ? mergeBody(existingCached, message)
      : message;
    mergeMessageIntoMailboxCaches(queryClient, forCache);

    setActiveMailbox((current) => {
      if (!current) {
        return current;
      }

      const exists = current.messages.some((entry) => entry.id === message.id);
      if (exists) {
        return {
          ...current,
          messages: current.messages.map((entry) =>
            entry.id === message.id ? mergeBody(entry, message) : entry,
          ),
        };
      }
      if (!messageBelongsToMailbox(forCache, current.selectedMailboxId)) {
        return current;
      }
      return {
        ...current,
        messages: sortMessagesByReceivedAt(
          mergeConversationSourceMessages(current.messages, [forCache]),
        ),
      };
    });
    patchThreadCaches(queryClient, (current) =>
      current.map((entry) =>
        entry.id === message.id ? mergeBody(entry, message) : entry,
      ),
    );
    setListThreadRelatedMessages((current) =>
      current.map((entry) =>
        entry.id === message.id ? mergeBody(entry, message) : entry,
      ),
    );
  });

  useEffect(() => {
    const mailbox = activeMailboxRef.current;
    const bodyTargetMessageId =
      selectedConversationMessageId ?? selectedMessageId;
    if (!bodyTargetMessageId || !mailbox) {
      let cancelled = false;
      queueMicrotask(() => {
        if (!cancelled) {
          setIsMessageBodyLoading(false);
        }
      });
      return () => {
        cancelled = true;
      };
    }

    const cached =
      selectedConversationMessages.find(
        (message) => message.id === bodyTargetMessageId,
      ) ??
      mailbox.messages.find((message) => message.id === bodyTargetMessageId) ??
      findCachedMailMessage(queryClient, bodyTargetMessageId);

    if (cached && messageHasLoadedBody(cached)) {
      let cancelled = false;
      queueMicrotask(() => {
        if (!cancelled) {
          setIsMessageBodyLoading(false);
        }
      });
      return () => {
        cancelled = true;
      };
    }

    let cancelled = false;
    // A sync changes the conversation too, so a body that failed is read again without a new skeleton or toast.
    const alreadyFailed = failedBodyRef.current === bodyTargetMessageId;
    queueMicrotask(() => {
      if (!cancelled && !alreadyFailed) {
        setIsMessageBodyLoading(true);
        setBodyFailedFor(null);
      }
    });

    void fetchMailMessageById(queryClient, {
      client: mailbox.client,
      session: mailbox.session,
      messageId: bodyTargetMessageId,
      requireBody: true,
    })
      .then((message) => {
        if (cancelled) return;
        failedBodyRef.current = null;
        applyLoadedMessage(message);
      })
      .catch((error) => {
        if (cancelled) return;
        failedBodyRef.current = bodyTargetMessageId;
        setBodyFailedFor(bodyTargetMessageId);
        log.error("Failed to load message body", error);
        if (!alreadyFailed) toast.error(mailErrorMessage(error, "Could not load message content."));
      })
      .finally(() => {
        if (!cancelled) {
          setIsMessageBodyLoading(false);
          setBodySettledFor(bodyTargetMessageId);
        }
      })
      .catch((error) => {
        log.error("Failed to load message body", error);
      });

    return () => {
      cancelled = true;
    };
  }, [
    bodyLoadAttempt,
    queryClient,
    selectedConversationMessageId,
    selectedConversationMessages,
    selectedMessageId,
  ]);

  useEffect(() => {
    const mailbox = activeMailboxRef.current;
    if (!selectedMessageId || !mailbox) {
      return;
    }

    const index = mailbox.messages.findIndex(
      (message) => message.id === selectedMessageId,
    );
    if (index < 0) {
      return;
    }

    const neighborIds = [
      mailbox.messages[index - 1],
      mailbox.messages[index + 1],
    ]
      .filter((message): message is JmapEmailMessage => Boolean(message))
      .map((message) => message.id);

    if (neighborIds.length === 0) {
      return;
    }

    let cancelled = false;
    void prefetchMailMessageBodies(queryClient, {
      client: mailbox.client,
      session: mailbox.session,
      messageIds: neighborIds,
    })
      .then(() => {
        if (cancelled) return;
        for (const messageId of neighborIds) {
          const loaded = findCachedMailMessage(queryClient, messageId);
          if (loaded && messageHasLoadedBody(loaded)) {
            applyLoadedMessage(loaded);
          }
        }
      })
      .catch((error) => {
        log.warn("Failed to prefetch message bodies", error);
      });

    return () => {
      cancelled = true;
    };
  }, [queryClient, selectedMessageId]);

  // Sent replies join the list's threads; once held, the Sent page shows at once on every switch and only its new messages download.
  useEffect(() => {
    const mailbox = activeMailboxRef.current;
    if (!mailbox || !mailbox.selectedMailboxId) {
      setListThreadRelatedMessages([]);
      return;
    }
    const sentMailbox = mailbox.mailboxes.find(
      (m) => m.role?.toLowerCase() === "sent",
    );
    if (!sentMailbox) {
      setListThreadRelatedMessages([]);
      return;
    }
    // Sent's own list already holds these messages, and the open Sent view refreshes its cache.
    if (sentMailbox.id === mailbox.selectedMailboxId) return;
    if (threadPrefetchedMailboxRef.current === sentMailbox.id) return;
    threadPrefetchedMailboxRef.current = sentMailbox.id;

    const { client, session } = mailbox;
    const held = queryClient.getQueryData<MailMailboxMessagesCache>(
      mailQueryKeys.mailboxMessages(sentMailbox.id),
    );
    if (held) setListThreadRelatedMessages(held.messages);
    void refreshHeldMailboxPage(client, session, sentMailbox.id, held, SENT_THREAD_PREFETCH_LIMIT)
      .then((sent) => {
        if (activeMailboxRef.current?.session !== session) return;
        seedMailMessageCache(queryClient, sentMailbox.id, sent);
        setListThreadRelatedMessages(sent.messages);
      })
      .catch((error: unknown) => {
        // Non-critical — thread grouping still works with mailbox-only messages
        log.warn("Failed to prefetch sent messages for thread grouping", error);
      })
      .finally(() => {
        threadPrefetchedMailboxRef.current = null;
      });
  }, [activeMailbox?.selectedMailboxId, queryClient]);

  // Recheck on message, vault or signer changes. Keyword updates never change encryption state.
  const syncSelectedMessageDecryption = useEffectEvent(
    (isCancelled: () => boolean) => {
      const mailbox = activeMailboxRef.current;
      if (!selectedMessage || !mailbox) {
        queueMicrotask(() => {
          if (!isCancelled()) clearDecryptedMessage();
        });
        return;
      }
      if (!selectedMessageBodyLoaded) {
        return;
      }
      const encState = classifyMessageEncryption(selectedMessage);
      const rawBlob = encState === "inline_pgp" ? null : mailOriginalBlobId(selectedMessage);
      // The reader shows a checked message only from what was read here, never from the mailbox preview.
      const showReadableBodies = () => {
        const shown = limitMailDisplayContent(extractMessageBodies(selectedMessage));
        setSelectedMessagePlaintext(shown.text);
        setSelectedMessageDecryptedHtml(shown.html);
        setSelectedMessageRead({ messageId: selectedMessage.id, state: "decrypted" });
      };
      const noteUnsignedSavedSigner = () => {
        const senderEmail = mailSignerAddress(selectedMessage.from);
        if (!senderEmail || encState !== "plain" || hasMailMimeSignature(selectedMessage)) return;
        void (async () => {
          const verification = await resolveMailSenderVerification({
            senderEmail, internalDomain: config?.defaultDomain, context: captureMailVerificationContext(), unsigned: true,
          });
          if (isCancelled() || verification.senderKeyTrustState?.kind !== "pinned") return;
          setSelectedMessageSenderKeyTrustState(verification.senderKeyTrustState);
          showReadableBodies();
        })().catch(() => { /* An unavailable index cannot establish a saved signer. */ });
      };
      if (!rawBlob && encState !== "inline_pgp" && encState !== "pgp_mime") {
        queueMicrotask(() => {
          if (isCancelled()) return;
          const signed = hasMailMimeSignature(selectedMessage);
          setSelectedMessagePlaintext(null);
          setSelectedMessageDecryptedHtml(null);
          setSelectedMessageRead(null);
          if (signed) showReadableBodies();
          setSelectedMessageDecryptedAttachments(null);
          setSelectedMessageSignatureVerificationState(signed ? "unverified" : "not_signed");
          setSelectedMessageSenderKeyTrustState(undefined);
          setSelectedMessageDecryptError(null);
          setSelectedMessageIsDecrypting(false);
        });
        noteUnsignedSavedSigner();
        return;
      }
      queueMicrotask(() => {
        if (isCancelled()) return;
        setSelectedMessageIsDecrypting(true);
        setSourceFailedFor(null);
        setSelectedMessageRead({
          messageId: selectedMessage.id,
          state: "pending",
        });
        setSelectedMessageDecryptError(null);
        setSelectedMessageDecryptedAttachments(
          encState === "pgp_mime" ? [] : null,
        );
      });
      let sourceFailed = false;
      const readSource = (blobId: string) =>
        mailbox.client.getBlobAsText(mailbox.session, blobId).catch((error: unknown) => {
          sourceFailed = true;
          throw error;
        });
      void (async () => {
        const verificationContext = captureMailVerificationContext();
        if (verificationContext.fingerprint.toUpperCase() !== mailbox.unlockedVault.publicKeyFingerprint.toUpperCase()) {
          throw new Error("Mail encryption session changed.");
        }
        let source: string;
        if (rawBlob) {
          source = await readSource(rawBlob);
        } else if (encState === "inline_pgp") {
          source = await resolveInlinePgpArmoredCiphertext({
            message: selectedMessage,
            fetchBlob: readSource,
          });
        } else {
          const blobId = extractPgpMimeCiphertextBlobId(
            selectedMessage.bodyStructure,
          );
          if (!blobId) {
            throw new Error(
              "Message not decrypted: its encrypted part is missing. Ask the sender to send it again.",
            );
          }
          source = await readSource(blobId);
        }
        if (isCancelled()) return;
        const senderEmail = mailSignerAddress(selectedMessage.from);
        const verification = await resolveMailSenderVerification({
          senderEmail,
          internalDomain: config?.defaultDomain,
          context: verificationContext,
        });
        assertMailVerificationContext(verificationContext);
        const decrypted = await mailCryptoWorkerClient.decryptMessage({
          ...(rawBlob ? { rawMime: source } : { armoredMessage: source }),
          senderEmail,
          senderPublicKeyArmored: verification.senderPublicKeyArmored,
          senderIsSelf: verification.senderKeyTrustState?.kind === "self",
          expectedVaultFingerprint: verificationContext.fingerprint,
        });
        if (isCancelled()) return;
        assertMailVerificationContext(verificationContext);
        const signer = resolveMailSignerReview(
          verification,
          decrypted.rawMimeFallback ? undefined : decrypted.attachedSenderKey,
          decrypted.rawMimeFallback ? undefined : decrypted.replacementSenderKey,
        );
        setSelectedMessageSenderKeyTrustState(signer.senderKeyTrustState);
        // The worker already stopped at the read limit, so its truncation result supplies the notice here.
        const shown = limitMailDisplayContent({
          text: decrypted.plaintext ?? decrypted.sourceText,
          html: decrypted.html,
          truncated: decrypted.truncated || decrypted.sourceTruncated,
        });
        if (rawBlob && decrypted.rawMimeFallback) throw new Error("Cannot verify MIME content.");
        if (decrypted.rawMimeFallback) {
          log.warn("Failed to parse decrypted MIME");
          setSelectedMessagePlaintext(shown.text);
          setSelectedMessageRead({
            messageId: selectedMessage.id,
            state: "decrypted",
          });
          setSelectedMessageDecryptedHtml(null);
          setSelectedMessageDecryptedAttachments(
            encState === "pgp_mime" ? [] : null,
          );
          setSelectedMessageSignatureVerificationState(
            resolveSignatureVerificationState(decrypted),
          );
          setSelectedMessageDecryptError(null);
          setSelectedMessageIsDecrypting(false);
          return;
        }
        const attachments = encState === "pgp_mime" || rawBlob
          ? listedDecryptedAttachments(decrypted.attachments)
          : null;
        if (!rawBlob) {
          queryClient.setQueryData(mailQueryKeys.decryptedPreview(selectedMessage.id), {
            text: shown.text,
            html: shown.html,
            attachments: attachments ?? [],
          });
          noteMailFiles(queryClient, new Map([[selectedMessage.id, hasDecryptedFile(attachments)]]));
        }
        setSelectedMessageDecryptedHtml(shown.html);
        setSelectedMessagePlaintext(shown.text);
        const review = signer.reviewSigner;
        setSelectedMessageRead({
          messageId: selectedMessage.id,
          state: "decrypted",
          reviewSigner: review ? async () => {
            if (isCancelled()) return false;
            assertMailVerificationContext(verificationContext);
            const saved = await review();
            if (saved && !isCancelled()) setSignerRevision((revision) => revision + 1);
            return saved;
          } : undefined,
        });
        setSelectedMessageDecryptedAttachments(attachments);
        setSelectedMessageSignatureVerificationState(
          resolveSignatureVerificationState(decrypted),
        );
        setSelectedMessageDecryptError(null);
        setSelectedMessageIsDecrypting(false);
      })().catch((error: unknown) => {
        if (isCancelled()) return;
        if (rawBlob) {
          showReadableBodies();
          setSelectedMessageDecryptedAttachments(null);
          setSelectedMessageSignatureVerificationState(
            hasMailMimeSignature(selectedMessage) ? "unverified" : "not_signed",
          );
          setSelectedMessageSenderKeyTrustState(undefined);
          setSelectedMessageIsDecrypting(false);
          noteUnsignedSavedSigner();
          return;
        }
        log.warn("Failed to decrypt message", error);
        setSelectedMessagePlaintext(null);
        setSelectedMessageRead({
          messageId: selectedMessage.id,
          state: resolveMailReadState({ error, decrypted: false }),
        });
        setSelectedMessageDecryptedHtml(null);
        setSelectedMessageDecryptedAttachments(
          encState === "pgp_mime" ? [] : null,
        );
        setSelectedMessageSignatureVerificationState("not_signed");
        setSelectedMessageSenderKeyTrustState(undefined);
        if (sourceFailed) setSourceFailedFor(selectedMessage.id);
        setSelectedMessageDecryptError(
          sourceFailed ? null : getMailReadLimitNotice(error) ?? "Message not decrypted on this device. Reload and try again, or open it on a device that holds your key.",
        );
        setSelectedMessageIsDecrypting(false);
      });
    },
  );

  useEffect(() => {
    let cancelled = false;
    syncSelectedMessageDecryption(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [selectedMessage?.id, selectedMessageBodyLoaded, config, signerRevision, sourceAttempt]);

  const readableParts = useReadableMailParts(selectedMessageBodyLoaded ? selectedMessage : null, activeMailbox);
  const selectedEncryption = selectedMessage ? classifyMessageEncryption(selectedMessage) : null;
  const selectedReadSettled =
    selectedMessage !== null &&
    selectedMessageRead !== null &&
    selectedMessageRead.messageId === selectedMessage.id &&
    selectedMessageRead.state !== "pending";
  const selectedDecryptSettled = !readableParts.picturesLoading &&
    ((selectedEncryption !== "inline_pgp" && selectedEncryption !== "pgp_mime" &&
      !(selectedMessage && mailOriginalBlobId(selectedMessage))) || selectedReadSettled);

  const {
    previews: conversationDecryptedPreviews,
    attachments: conversationAttachments,
    loading: conversationPreviewsLoading,
  } = useConversationDecryptedPreviews({
    messages: selectedConversationMessages,
    client: activeMailbox?.client,
    session: activeMailbox?.session,
    config,
    selectedMessageId: selectedMessage?.id ?? null,
  });

  useEffect(() => {
    if (!selectedMessageId) return;
    manualUnreadWhileOpenRef.current = null;

    const mailbox = activeMailboxRef.current;
    if (!mailbox) return;
    const msg =
      mailbox.messages.find((m) => m.id === selectedMessageId) ??
      findCachedMailMessage(queryClient, selectedMessageId);
    if (!msg || msg.keywords?.["$seen"]) return;

    const listSettings = readMailListSettings();
    if (listSettings.markAsReadDelay === "never") return;

    const messageId = selectedMessageId;
    const nonces = autoReadNonceRef.current;
    const nonce = bumpAutoReadNonce(nonces, messageId);
    const delayMs =
      listSettings.markAsReadDelay === "delayed" ? MARK_AS_READ_DELAY_MS : 0;

    const applyOptimisticRead = () => {
      const markRead = (keywords: Record<string, boolean>) => ({
        ...keywords,
        $seen: true,
      });
      setActiveMailbox((cur) =>
        cur
          ? {
              ...cur,
              messages: patchMessagesKeywords(
                cur.messages,
                messageId,
                markRead,
              ),
            }
          : cur,
      );
      patchThreadCaches(queryClient, (cur) =>
        patchMessagesKeywords(cur, messageId, markRead),
      );
      setListThreadRelatedMessages((cur) =>
        patchMessagesKeywords(cur, messageId, markRead),
      );
      const cached =
        activeMailboxRef.current?.messages.find((m) => m.id === messageId) ??
        findCachedMailMessage(queryClient, messageId) ??
        msg;
      mergeMessageIntoMailboxCaches(
        queryClient,
        withMessageKeywords(cached, markRead),
      );
    };

    let isMarking = false;
    const timer = setTimeout(() => {
      if (autoReadNonceRef.current.get(messageId) !== nonce) return;
      if (manualUnreadWhileOpenRef.current === messageId) return;

      const currentMailbox = activeMailboxRef.current;
      if (!currentMailbox) return;
      const currentMsg =
        currentMailbox.messages.find((m) => m.id === messageId) ??
        findCachedMailMessage(queryClient, messageId);
      if (!currentMsg || currentMsg.keywords?.["$seen"]) return;

      isMarking = true;
      applyOptimisticRead();

      void trackAutoReadWrite(true, messageId, () =>
        currentMailbox.client.markAsRead(currentMailbox.session, messageId),
      )
        .then(() => {
          if (autoReadNonceRef.current.get(messageId) !== nonce) {
            return trackAutoReadWrite(false, messageId, () =>
              currentMailbox.client.markAsUnread(
                currentMailbox.session,
                messageId,
              ),
            );
          }
          return undefined;
        })
        .catch((err) => {
          log.error("Failed to mark message as read", err);
        });
    }, delayMs);

    return () => {
      clearTimeout(timer);
      // Mail already shown as read stays read when its reader closes before the server answers.
      if (!isMarking) bumpAutoReadNonce(nonces, messageId);
    };
  }, [queryClient, selectedMessageId]);

  const requestedMailboxRef = useRef<string | null>(null);
  /** Counts the refreshes that replaced the list, because an older page may still hold mail they no longer found. */
  const listRefreshesRef = useRef(0);

  const refreshMailboxMessages = async (mailboxId: string) => {
    if (!activeMailbox) return;
    requestedMailboxRef.current = mailboxId;
    const { client, session } = activeMailbox;
    const held = queryClient.getQueryData<MailMailboxMessagesCache>(
      mailQueryKeys.mailboxMessages(mailboxId),
    );
    // A late answer for a mailbox the user has already left must not replace the one on screen.
    const show = (list: MailMailboxMessagesCache) => {
      if (requestedMailboxRef.current !== mailboxId) return;
      seedMailMessageCache(queryClient, mailboxId, list);
      listRefreshesRef.current += 1;
      setLoadMoreFailed(false);
      setActiveMailbox((cur) =>
        cur ? { ...cur, selectedMailboxId: mailboxId, ...list } : cur,
      );
      setSelectedMessageId((curId) => {
        if (!curId) return null;
        if (list.messages.some((message) => message.id === curId)) return curId;
        if (findCachedMailMessage(queryClient, curId)) return curId;
        return null;
      });
    };
    const pageSize = resolveMailboxMessagesPageSize(
      activeMailbox.mailServerPolicy,
      MAILBOX_MESSAGES_PAGE_SIZE,
    );
    const refresh = async () => {
      // A mailbox opened before shows at once from memory; only its flags are checked and only new messages downloaded.
      if (held) show(held);
      const refreshed = await mailMoves.readSettled(() =>
        refreshHeldMailboxPage(client, session, mailboxId, held, pageSize),
      );
      if (refreshed) show(refreshed);
    };
    if (!held) setIsBusy(true);
    await refresh()
      .catch((error: unknown) => {
        log.error("Failed to load mailbox messages", error);
        toast.error(mailErrorMessage(error, "Could not load messages."));
      })
      .finally(() => {
        if (!held) setIsBusy(false);
      });
  };

  const loadMoreMessages = async () => {
    if (!activeMailbox?.selectedMailboxId || !activeMailbox.hasMore || isLoadingMore) return;
    const { client, session, selectedMailboxId: mailboxId } = activeMailbox;
    const isOpen = (list: ActiveMailboxState | null): list is ActiveMailboxState => list?.selectedMailboxId === mailboxId;
    const pageSize = resolveMailboxMessagesPageSize(
      activeMailbox.mailServerPolicy,
      MAILBOX_MESSAGES_PAGE_SIZE,
    );
    setIsLoadingMore(true);
    setLoadMoreFailed(false);
    let refreshes = listRefreshesRef.current;
    const isWanted = () => refreshes === listRefreshesRef.current;
    const fetchNextPage = async () => {
      const readNext = () => {
        const list = isOpen(activeMailboxRef.current) ? activeMailboxRef.current : activeMailbox;
        refreshes = listRefreshesRef.current;
        return client.getMailboxMessagesAfter(session, mailboxId, loadedRows(list), pageSize);
      };
      // Behind a list that a refresh replaced meanwhile, this page could leave a gap or bring back mail that has left.
      const page = await mailMoves.readSettled(readNext, isWanted);
      const current = activeMailboxRef.current;
      if (!page || !isOpen(current)) return;
      const append = ({ messages, loadedTo }: MailMailboxMessagesCache): MailMailboxMessagesCache => ({
        messages: sortMessagesByReceivedAt([...messages, ...appendMailboxMessages(messages, page.messages)]),
        hasMore: page.hasMore,
        loadedTo: page.messages.at(-1) ?? loadedTo,
      });
      seedMailMessageCache(queryClient, mailboxId, append(current));
      setActiveMailbox((cur) => (isOpen(cur) ? { ...cur, ...append(cur) } : cur));
    };
    await fetchNextPage().catch((error: unknown) => {
      log.error("Failed to load more messages", error);
      if (!isOpen(activeMailboxRef.current) || !isWanted()) return;
      setLoadMoreFailed(true);
      if (isOnConnectionCard("mail")) return;
      toast.error(mailErrorMessage(error, "Could not load more messages. Refresh to try again."), { id: "mail-load-more" });
    }).finally(() => setIsLoadingMore(false));
  };

  const retryFailedPage = useEffectEvent(async () => {
    if (loadMoreFailed) await loadMoreMessages();
  });
  useEffect(() => onServiceRecovered("mail", () => retryFailedPage()), []);

  const handleSignIn = async () => {
    const openingSession = getActiveE2eeSession();
    if (!openingSession || openingSession.userId !== accountUserId) return;
    if (!config || !mailboxStatus || !mailboxEmail) return;
    const attempt = { session: openingSession };
    mailboxOpenAttemptRef.current = attempt;
    const isCurrent = () => mailboxOpenAttemptRef.current === attempt && getActiveE2eeSession() === openingSession;
    setIsBusy(true);
    setSignInFailed(false);
    const openMailbox = async () => {
      let email = mailboxEmail.trim().toLowerCase();

      const prefetch = accountUserId
        ? ensureMailOpenPrefetch({
            userId: accountUserId,
            config,
          })
        : null;
      const tokenManager =
        prefetch?.tokenManager ?? createMailOAuthTokenManager(config.oauth);
      const client =
        prefetch?.client ??
        new StalwartJmapClient({
          baseUrl: config.discoveryBaseUrl,
          getAccessToken: () => tokenManager.getAccessToken(),
          onUnauthorized: async () => {
            tokenManager.clear();
            client.clearCachedSession();
            try {
              await tokenManager.getAccessToken();
            } catch (error) {
              log.warn(
                "Could not refresh mail token after unauthorized response",
                {
                  error,
                },
              );
            }
          },
        });

      if (!mailboxStatus.provisioned) {
        // Provisioning mints and seals the vault secret itself, so the server can never read a new mailbox.
        const provisioned = await bootstrapMailboxForAccount({
          email: accountEmail,
          displayName: accountDisplayName,
          userId: accountUserId,
        });
        if (!isCurrent()) return;
        email = provisioned.mailbox.email.trim().toLowerCase();
        queryClient.setQueryData(mailQueryKeys.accountStatus(accountUserId), {
          email: provisioned.mailbox.email,
          displayName: provisioned.mailbox.displayName,
          provisioned: true,
        });
        // Fresh vault KDF params invalidate any pre-provision derived key.
        if (accountUserId) {
          await deleteStoredDerivedVaultKey(accountUserId).catch(
            () => undefined,
          );
        }
      }

      if (!isCurrent()) return;
      const [jmapSession, backup] = await Promise.all([
        (prefetch?.discoveryPromise ?? Promise.reject()).catch(() =>
          client.discoverSession(),
        ),
        loadMailVaultBackup(email),
      ]);

      if (!isCurrent()) return;
      const [bootstrap, opened] = await Promise.all([
        client.bootstrapMailboxState(jmapSession),
        openMailVaultBackup(backup, accountUserId),
      ]);
      if (!isCurrent()) return;
      const { vault: unlockedVault, passphrase: effectivePassphrase } = opened;

      const {
        accountSettings,
        emailSettings,
        jmapSettings,
        mailboxes,
        identities,
      } = bootstrap;
      const stalwartPolicy = { emailSettings, jmapSettings };

      // Not on the critical path for showing inbox.
      void client.ensureEncryptOnAppendDisabled(jmapSession).catch((error) => {
        log.warn(
          "Failed to disable Stalwart encryptOnAppend on sign-in",
          error,
        );
      });

      const mailServerPolicy = resolveMailServerPolicy({
        session: jmapSession,
        emailSettings: stalwartPolicy.emailSettings,
        jmapSettings: stalwartPolicy.jmapSettings,
        configPolicy: config?.serverLimits ?? null,
      });
      client.setMailServerPolicy(
        mailServerPolicy,
        config?.serverLimits ?? null,
      );
      const mailboxPageSize = resolveMailboxMessagesPageSize(
        mailServerPolicy,
        MAILBOX_MESSAGES_PAGE_SIZE,
      );

      const initialMailboxId = getPrimaryMailboxId(mailboxes, "inbox") ?? mailboxes[0]?.id ?? null;
      const [, inboxResult] = await Promise.all([
        mailCryptoWorkerClient.loadVault({
          privateKeyArmored: unlockedVault.encryptedPrivateKeyArmored,
          privateKeyPassphrase: effectivePassphrase,
          publicKeyArmored: unlockedVault.publicKeyArmored,
          previousPrivateKeysArmored: previousPrivateKeysArmored(unlockedVault),
          ownerUserId: unlockedVault.userId,
          ownAddresses: collectOwnMailAddresses([email, unlockedVault.email, jmapSession.username, ...identities.map((identity) => identity.email)]),
        }),
        initialMailboxId
          ? client.getMailboxMessages(jmapSession, initialMailboxId, {
              limit: mailboxPageSize,
            })
          : Promise.resolve({
              messages: [] as JmapEmailMessage[],
              hasMore: false,
            }),
      ]);
      if (!isCurrent()) return;
      const inbox = listFromPage(inboxResult);
      if (initialMailboxId) seedMailMessageCache(queryClient, initialMailboxId, inbox);
      setActiveMailbox({
        client,
        session: jmapSession,
        mailboxes,
        identities,
        pickerIdentities: capIdentitiesForPicker(identities, mailServerPolicy),
        ...inbox,
        unlockedVault,
        storedVault: opened.stored,
        accountEncryptedAtRest: isMailAccountEncryptedAtRest(accountSettings),
        email,
        selectedMailboxId: initialMailboxId,
        mailServerPolicy,
      });
      setSelectedMessageId(null);
      setLoginPassword(effectivePassphrase);
      resealSavedMailKeys(queryClient).catch(() => log.warn("Saved mail keys wait for the next start"));
    };
    await openMailbox().catch((error: unknown) => {
      if (!isCurrent()) return;
      setSignInFailed(true);
      log.error("Mail sign-in failed", error);
      if (isOnConnectionCard("mail") || isOnConnectionCard("api")) return;
      toast.error(mailErrorMessage(error, "Could not open the mailbox."));
    }).finally(() => {
      if (!isCurrent()) return;
      mailboxOpenAttemptRef.current = null;
      setIsBusy(false);
    });
  };

  const mailboxOpenFailed =
    !activeMailbox &&
    !isBusy &&
    (signInFailed ||
      (!config && configError !== null) ||
      (!mailboxStatus && mailboxStatusError !== null));

  // Once the missing answers are in, the mailbox opens by itself.
  const retryOpenMailbox = async () => {
    await Promise.all([
      config ? null : refetchConfig(),
      mailboxStatus ? null : refetchMailboxStatus(),
      config && mailboxStatus ? handleSignIn() : null,
    ]).catch((error: unknown) => log.error("Mail sign-in failed", error));
  };

  const reopenAfterOutage = useEffectEvent(async () => {
    if (mailboxOpenFailed) await retryOpenMailbox();
  });
  useEffect(() => {
    const stops = [
      onServiceRecovered("mail", () => reopenAfterOutage()),
      onServiceRecovered("api", () => reopenAfterOutage()),
    ];
    return () => stops.forEach((stop) => stop());
  }, []);

  /** Checks the mail server while no mailbox, and so no client, is open. */
  const mailboxProbe =
    config && accountUserId
      ? {
          probeReachability: async () => {
            const { client, discoveryPromise } = ensureMailOpenPrefetch({ userId: accountUserId, config });
            await discoveryPromise;
            await client.probeReachability();
          },
        }
      : null;

  const autoOpenMailbox = useEffectEvent(() => handleSignIn());

  useEffect(() => {
    if (!encryptionUnlocked || !session?.user || isSessionPending || isMailboxStatusLoading) {
      return;
    }
    if (!config) {
      return;
    }
    if (isBusy || activeMailbox || hasAttemptedAutoOpenRef.current) {
      return;
    }

    hasAttemptedAutoOpenRef.current = true;
    queueMicrotask(() => {
      setAttemptedMailboxOpenEpoch(mailboxOpenEpoch);
      if (mailboxStatus) {
        void autoOpenMailbox().catch((error) => {
          log.error("Mail sign-in failed", error);
        });
      }
    });
  }, [
    activeMailbox,
    config,
    encryptionUnlocked,
    isBusy,
    isMailboxStatusLoading,
    isSessionPending,
    mailboxStatus,
    mailboxOpenEpoch,
    session?.user,
  ]);

  const recoverSend = (mailbox: ActiveMailboxState, scope: string) =>
    createMailSendRecovery(
      () => activeMailboxRef.current?.session === mailbox.session && isMailSendScopeOpen(scope),
      (notice) => toast(notice),
      (wake) => {
        window.addEventListener("online", wake);
        return () => window.removeEventListener("online", wake);
      },
    );

  const refreshActiveMailboxPolicy = async (
    mailbox: ActiveMailboxState,
    options?: { force?: boolean },
  ): Promise<ActiveMailboxState> => {
    const mailServerPolicy =
      (await mailbox.client.syncMailServerPolicy(mailbox.session, options)) ??
      mailbox.mailServerPolicy;
    const pickerIdentities = capIdentitiesForPicker(
      mailbox.identities,
      mailServerPolicy,
    );

    setActiveMailbox((current) =>
      current && current.session === mailbox.session
        ? {
            ...current,
            mailServerPolicy,
            pickerIdentities,
          }
        : current,
    );

    return {
      ...mailbox,
      mailServerPolicy,
      pickerIdentities,
    };
  };

  const handleComposeImageUpload = async (
    original: File,
  ): Promise<InlineImageUpload | null> => {
    if (!activeMailbox) return null;
    const uploadImage = async () => {
      const [prepared] = await prepareOutgoingImageFiles([original]);
      const file = prepared ?? original;
      const contentType = file.type || "application/octet-stream";
      const [dataUrl, content] = await Promise.all([
        readBlobAsDataUrl(file),
        file.arrayBuffer().then((buffer) => new Uint8Array(buffer)),
      ]);
      const cid = `${crypto.randomUUID()}@solace`;
      registerComposeInlineImage({
        cid,
        blobId: null,
        type: contentType,
        name: file.name,
        size: file.size,
        dataUrl,
        content,
      });
      return { src: dataUrl, cid };
    };
    return uploadImage().catch((error: unknown) => {
      log.error("Inline image upload failed", error);
      toast.error(`Failed to upload ${original.name}`);
      return null;
    });
  };

  /** Says the message went out, or offers Undo while it is held, which reopens it in the composer. */
  const announceSend = (input: {
    mailbox: ActiveMailboxState;
    draftsMailboxId: string;
    hold: MailSendHold | undefined;
    sendResult: SentJmapMessage;
    sentMessage: string;
    draft: ComposeDraft;
  }) => {
    const { mailbox, draftsMailboxId, sentMessage } = input;
    const hold = remainingMailSendHold(input.hold, input.sendResult, Date.now());
    if (!isMailSendHeld(hold, Date.now())) {
      toast(sentMessage);
      return;
    }
    if ("until" in hold) {
      queryClient.invalidateQueries({ queryKey: mailQueryKeys.scheduledSends(session?.user?.id ?? null) }).catch(() => undefined);
    }
    const { submissionId } = input.sendResult;
    let copyEmailId = input.sendResult.emailId;
    announceHeldSend({
      hold,
      submissionId,
      sentMessage,
      timezone: resolveTimezone(settings?.timezone),
      timeFormat,
      cancel: async () => {
        copyEmailId = copyEmailId || (await mailbox.client.findScheduledCopy(mailbox.session, submissionId));
        return mailbox.client.cancelHeldSubmission(mailbox.session, { submissionId, copyEmailId, draftsMailboxId });
      },
      hasCopy: () => Boolean(copyEmailId),
      moveToDrafts: () =>
        mailbox.client.moveCanceledSendToDrafts(mailbox.session, { copyEmailId, draftsMailboxId }),
      onCanceled: () => {
        getMailComposeBridge()?.restoreDraft(input.draft, copyEmailId || null);
        // The conversation shows the message as sent until its thread is read again.
        setOptimisticConversationMessages([]);
        if (input.sendResult.threadId) loadConversationThread(input.sendResult.threadId);
        queryClient.invalidateQueries({ queryKey: mailQueryKeys.scheduledSends(session?.user?.id ?? null) }).catch(() => undefined);
      },
    });
  };

  const recoverAfterRestart = useEffectEvent(() => {
    if (!activeMailbox || !encryptionUnlocked) return;
    const mailbox = activeMailbox;
    const draftsMailboxId = getPrimaryMailboxId(mailbox.mailboxes, "drafts");
    if (!draftsMailboxId) return;
    recoverOutgoing(mailbox, (draft, sendResult) => {
      const hold = sendResult.scheduledFor
        ? { until: sendResult.scheduledFor }
        : sendResult.undoUntil ? { forSeconds: (sendResult.undoUntil - Date.now()) / 1000 } : undefined;
      announceSend({ mailbox, draftsMailboxId, hold, sendResult, draft, sentMessage: "Your message was sent." });
    }).catch(() => toast.error("Couldn't check interrupted sends in this browser."));
  });
  const sendingSession = activeMailbox?.session;
  useEffect(() => {
    if (sendingSession && encryptionUnlocked) recoverAfterRestart();
  }, [sendingSession, encryptionSession, encryptionUnlocked]);

  const handleSendMessage = async (options?: {
    skipAttachmentCheck?: boolean;
    sendAt?: string;
  }) => {
    if (!activeMailbox || composeSendInFlightRef.current) return;
    const bridge = getMailComposeBridge();
    const draft = bridge?.getDraft();
    const composeSessionId = bridge?.getComposeSessionId();
    if (!draft || composeSessionId == null) {
      toast.error("Compose is not available.");
      return;
    }
    const {
      to: composeTo,
      cc: composeCc,
      bcc: composeBcc,
      subject: composeSubject,
      body: composeBody,
      htmlBody: composeHtmlBody,
      attachments: composeAttachments,
      replyContext: composeReplyContext,
      identityId: composeIdentityId,
      draftId: composeDraftId,
      plainTextMode,
    } = draft;
    const composeSettings = readMailComposeSettings();
    if (!composeTo.trim()) {
      toast.error("Enter a recipient email address.");
      return;
    }
    if (!composeSubject.trim()) {
      toast.error("Enter a subject line.");
      return;
    }

    const recipientValidation = validateComposeRecipients({
      to: composeTo,
      cc: composeCc,
      bcc: composeBcc,
      subject: composeSubject,
    });
    const recipientError =
      recipientValidation.errors.to ??
      recipientValidation.errors.recipients ??
      recipientValidation.errors.subject;
    if (recipientError) {
      toast.error(recipientError);
      return;
    }

    const draftsMailboxId = getPrimaryMailboxId(
      activeMailbox.mailboxes,
      "drafts",
    );
    const sentMailboxId = getPrimaryMailboxId(activeMailbox.mailboxes, "sent");
    const identity =
      findMailSender(activeMailbox.identities, composeIdentityId) ?? activeMailbox.identities[0];
    const identityId = identity?.id;
    if (!draftsMailboxId || !identityId) {
      toast.error(
        "This mailbox is missing a draft mailbox or sending identity.",
      );
      return;
    }

    let outgoing: Awaited<ReturnType<typeof beginOutgoing>> = null;
    const releaseEditor = () => {
      composeSendInFlightRef.current = false;
      setIsBusy(false);
    };
    composeSendInFlightRef.current = true;
    setIsBusy(true);
    const send = async () => {
      if (!plainTextMode) {
        await waitForQuotedInlineImageHydration();
        if (htmlHasUnhydratedInlinePlaceholders(composeHtmlBody))
          throw new Error(
            "Inline images are still loading. Try again in a moment.",
          );
      }
      // The send replaces the stored draft itself, so a pending autosave would only seal a throwaway copy.
      await settleComposeDraftSave();
      const recovery = recoverSend(activeMailbox, `compose:${composeSessionId}`);
      const mailbox = await recovery.run(() => refreshActiveMailboxPolicy(activeMailbox, { force: true }));
      const recipients = parsedAddressesToEmails(recipientValidation.to);
      const ccRecipients = recipientValidation.cc.length
        ? parsedAddressesToEmails(recipientValidation.cc)
        : undefined;
      const bccRecipients = recipientValidation.bcc.length
        ? parsedAddressesToEmails(recipientValidation.bcc)
        : undefined;
      const allRecipients = [
        ...recipients,
        ...(ccRecipients ?? []),
        ...(bccRecipients ?? []),
      ];

      const fromEmail = identity.email;
      const fromName = identity.name ?? null;
      // The signature is ordinary body text by now, so the message goes out exactly as written.
      const { textBody: outgoingText, htmlBody: outgoingHtml } =
        resolveOutgoingComposeBodies({
          body: composeBody,
          htmlBody: plainTextMode ? "" : composeHtmlBody,
        });
      const internalDomain = sendingMailDomain(config);
      const willEncrypt = shouldEncryptOutgoingMail(
        allRecipients,
        internalDomain,
      );
      const unanswered = hasUnansweredMailSend(`compose:${composeSessionId}`);
      const { hold, error: holdError } = resolveMailSendHold({
        sendAt: options?.sendAt,
        undoSendSeconds: composeSettings.undoSendSeconds,
        policy: mailbox.mailServerPolicy,
        hasExternalRecipients: !willEncrypt,
        now: Date.now(),
        unanswered,
      });
      if (holdError) throw new Error(holdError);
      const preparedAttachments = await prepareOutgoingAttachments(
        composeAttachments,
        {
          maxBytes: mailbox.mailServerPolicy.limits.maxOutgoingAttachmentBytes,
        },
      );
      // Encrypted mail keeps its images embedded, so one HTML body holds the whole message.
      const rewritten: {
        html: string | undefined;
        attachments: ReturnType<
          typeof rewriteComposeInlineImages
        >["attachments"];
      } =
        !plainTextMode && outgoingHtml && !willEncrypt
          ? rewriteComposeInlineImages(outgoingHtml, (index) => `${index}.${composeSessionId}@solace`)
          : { html: outgoingHtml, attachments: [] };
      const htmlForSend = plainTextMode
        ? undefined
        : (rewritten.html ?? outgoingHtml);
      const inlineMimeAttachments: OutgoingMimeAttachment[] =
        rewritten.attachments.map((image) => ({
          filename: image.name,
          contentType: image.type,
          content: image.content,
          cid: image.cid,
          disposition: "inline" as const,
        }));
      const fileMimeAttachments: OutgoingMimeAttachment[] =
        preparedAttachments.map(({ filename, contentType, content }) => ({
          filename,
          contentType,
          content,
        }));
      const mimeAttachments =
        inlineMimeAttachments.length > 0 || fileMimeAttachments.length > 0
          ? [...inlineMimeAttachments, ...fileMimeAttachments]
          : undefined;
      const embeddedImagesError = willEncrypt && !plainTextMode ? getEmbeddedImagesSizeError(outgoingHtml) : null;
      if (embeddedImagesError) throw new Error(embeddedImagesError);
      // The Sent copy keeps its images embedded, like the encrypted mail.
      const selfCopy = selfCopyWithEmbeddedImages(
        { text: outgoingText, html: htmlForSend, attachments: fileMimeAttachments },
        plainTextMode ? undefined : outgoingHtml,
      );
      const content = {
        activeMailbox: mailbox,
        plaintext: outgoingText,
        html: htmlForSend,
        mimeAttachments:
          plainTextMode && fileMimeAttachments.length > 0
            ? fileMimeAttachments
            : mimeAttachments,
      };
      const previousDraftId = bridge?.getDraftIdRef() ?? composeDraftId ?? undefined;
      const handOff = async () => {
        if (outgoing || getMailComposeBridge()?.getComposeSessionId() !== composeSessionId) return;
        if (getActiveE2eeSession() !== encryptionSession) throw new Error("Mail session changed.");
        outgoing = await beginOutgoing(composeSessionId, { ...draft, draftId: previousDraftId ?? null }, options?.sendAt ?? null);
        if (!outgoing) return;
        if (getMailComposeBridge()?.getComposeSessionId() === composeSessionId) bridge?.resetDraft(true);
        releaseEditor();
      };
      const prepared = unanswered ? await describeSubmittedMessage(content, willEncrypt) : await recovery.run(() => resolveOutgoingMessageBody({
        ...content,
        recipients: allRecipients,
        internalDomain,
        sentCopyContent: selfCopy.html === htmlForSend ? undefined : selfCopy,
        sign: composeSettings.signOutgoingMail,
        onRecipientsReady: handOff,
      }));
      if (unanswered) await handOff();
      const {
        textBody,
        encrypted,
        pgpMimeCiphertext,
        pgpMimeMessage,
        signedMimeMessage,
        sentCopyCiphertext,
        contentFingerprint,
        isCurrent: isVaultCurrent,
      } = prepared;
      const isCurrent = () => isMailSendScopeOpen(`compose:${composeSessionId}`) && isVaultCurrent();
      const htmlBody = encrypted || signedMimeMessage || plainTextMode ? undefined : htmlForSend;

      if (!willEncrypt) {
        await recovery.run(() => mailbox.client.ensureEncryptOnAppendDisabled(mailbox.session));
      }

      let uploadedAttachments: JmapAttachmentInput[] | undefined;
      if (prepared.kind === "plaintext") {
        uploadedAttachments = await uploadPlaintextMailAttachments(
          prepared,
          async () => {
            // Inserted images reach the server only now, for a plaintext send; encrypted mail carries them inside its ciphertext.
            const inlineJmapAttachments = await runTasksWithConcurrencyLimit(
              rewritten.attachments.map(
                ({ content, ...attachment }) =>
                  async () => ({
                    ...attachment,
                    blobId:
                      attachment.blobId ??
                      (
                        await uploadPlaintextMailAttachments(prepared, () =>
                          recovery.run(() => mailbox.client.uploadPreparedAttachment(
                            mailbox.session,
                            {
                              filename: attachment.name,
                              contentType: attachment.type,
                              size: attachment.size,
                              content: content.slice(),
                            },
                            isCurrent,
                          )),
                        )
                      ).blobId,
                  }),
              ),
              mailbox.mailServerPolicy.maxConcurrentUploads,
            );
            const fileUploads =
              preparedAttachments.length > 0
                ? await runTasksWithConcurrencyLimit(
                    preparedAttachments.map(
                      (attachment) => () =>
                        uploadPlaintextMailAttachments(prepared, () =>
                          recovery.run(() => mailbox.client.uploadPreparedAttachment(
                            mailbox.session,
                            attachment,
                            isCurrent,
                          )),
                        ),
                    ),
                    mailbox.mailServerPolicy.maxConcurrentUploads,
                  )
                : [];
            const uploaded = [...inlineJmapAttachments, ...fileUploads];
            if (uploaded.length > 0) {
              validateUploadedAttachmentSet(
                [
                  ...rewritten.attachments.map((attachment) => ({
                    filename: attachment.name,
                    size: attachment.size,
                  })),
                  ...preparedAttachments.map((attachment) => ({
                    filename: attachment.filename,
                    size: attachment.size,
                  })),
                ],
                uploaded,
              );
            }
            return uploaded.length ? uploaded : undefined;
          },
        );
      }

      const sendResult = await mailbox.client.sendMessage(mailbox.session, {
        recovery,
        onSubmitting: outgoing?.onSubmitting,
        sendScope: `compose:${composeSessionId}`,
        contentFingerprint,
        isCurrent: () => isVaultCurrent() && getActiveE2eeSession() === encryptionSession,
        isUiCurrent: () => isMailSendScopeOpen(`compose:${composeSessionId}`) && getMailComposeBridge()?.getComposeSessionId() === composeSessionId,
        getCurrentDraftId: () => {
          const current = getMailComposeBridge();
          const sessionId = current?.getComposeSessionId();
          return sessionId && isMailSendScopeOpen(`compose:${sessionId}`) ? current?.getDraftIdRef() ?? null : null;
        },
        draftsMailboxId,
        sentMailboxId,
        fromEmail,
        fromName,
        to: recipients,
        cc: ccRecipients,
        bcc: bccRecipients,
        subject: composeSubject.trim(),
        textBody,
        htmlBody,
        identityId,
        attachments: uploadedAttachments,
        pgpMimeCiphertext,
        pgpMimeMessage,
        signedMimeMessage,
        sentCopyCiphertext,
        inReplyTo: composeReplyContext?.inReplyTo,
        references: composeReplyContext?.references,
        previousDraftId,
        hold,
        answersMasked: composeReplyContext?.answersMasked,
      });
      completeMailSendAttempt(getPrimaryMailAccountId(mailbox.session), `compose:${composeSessionId}`);
      if (outgoing && !outgoing.current()) return;
      outgoing?.finish();
      announceRefusedRecipients(sendResult);
      const sentMessage = encrypted ? "Encrypted message sent." : signedMimeMessage ? "Signed message sent." : "Message sent.";
      const announceSent = () => announceSend({ mailbox, draftsMailboxId, hold, sendResult, sentMessage, draft });
      if (!outgoing && (!isMailSendScopeOpen(`compose:${composeSessionId}`) || getMailComposeBridge()?.getComposeSessionId() !== composeSessionId)) {
        announceSent();
        return;
      }
      const effectiveThreadId =
        sendResult?.threadId ?? composeReplyContext?.threadId ?? null;
      if (composeReplyContext) {
        appendConversationMessage(
          createOptimisticReplyMessage({
            fromEmail,
            to: recipients,
            subject: composeSubject.trim(),
            textBody: outgoingText,
            sentMailboxId,
            threadId: effectiveThreadId,
            inReplyTo: composeReplyContext.inReplyTo,
            references: composeReplyContext.references,
          }),
        );
      }
      if (previousDraftId) {
        setActiveMailbox((cur) => {
          if (!cur) return cur;
          const remaining = cur.messages.filter(
            (message) => message.id !== previousDraftId,
          );
          if (remaining.length === cur.messages.length) return cur;
          return { ...cur, messages: remaining };
        });
        setSelectedMessageId((cur) => (cur === previousDraftId ? null : cur));
      }
      if (!outgoing) getMailComposeBridge()?.resetDraft();
      const recentEntries = [
        ...recipientValidation.to,
        ...recipientValidation.cc,
        ...recipientValidation.bcc,
      ]
        .filter(
          (address) => !isCurrentUserMailAddress(address.email, mailbox.email),
        )
        .map((address) => ({
          email: address.email,
          displayName: address.name,
        }));
      if (recentEntries.length > 0) {
        recordUsage(recentEntries, "mail");
      }
      announceSent();
      // Reload only the thread; realtime sync updates the inbox so the sent draft never flashes there.
      if (effectiveThreadId) {
        loadConversationThread(effectiveThreadId);
      }
    };
    await trackComposeSend(composeSessionId, send().then(() => true, (error: unknown) => {
      log.error("Failed to send mail", {
        error,
        statusCode:
          error &&
          typeof error === "object" &&
          "statusCode" in error &&
          typeof (error as { statusCode?: unknown }).statusCode === "number"
            ? (error as { statusCode: number }).statusCode
            : undefined,
        to: composeTo,
        cc: composeCc,
        bcc: composeBcc,
        attachmentCount: composeAttachments.length,
        hasHtmlBody: hasComposeHtmlBody(composeHtmlBody),
        isReply: Boolean(composeReplyContext),
      });
      const reason = mailErrorMessage(error, "Could not send the message.");
      if (outgoing) outgoing.fail(reason);
      else toast.error(reason);
      if (error instanceof EarlierVersionSentError) announceRefusedRecipients(error);
      return false;
    })).finally(() => {
      if (!outgoing) releaseEditor();
    });
  };

  /** Leaves mail that is going away: the reader moves on or closes, also when that mail was picked inside a conversation. */
  const leaveMessages = (messageIds: string[], options?: MailAdvanceOptions) => {
    const isOpenLeaving = openMessageId !== null && messageIds.includes(openMessageId);
    setSelectedMessageId((cur) =>
      cur && (messageIds.includes(cur) || (isOpenLeaving && cur === selectedMessageId))
        ? (options?.advanceTo ?? null)
        : cur,
    );
    setSelectedConversationMessageId((cur) =>
      cur && messageIds.includes(cur) ? null : cur,
    );
  };

  const moveOut = (messageIds: string[], target: MailMoveTarget, options?: MailAdvanceOptions) => {
    leaveMessages(messageIds, options);
    mailMoves.move(messageIds, target);
  };

  /** Destroys what is in Trash, so mail an Undo is taking out of it, or a sent reply in the same conversation, stays. */
  const deletePermanently = async (
    messageIds: string[],
    trashMailboxId: string,
    options?: MailAdvanceOptions,
  ) => {
    if (!activeMailbox) return;
    setIsBusy(true);
    const destroyMessages = () =>
      mailMoves.destroy(
        messageIds,
        trashMailboxId,
        (inTrash) => activeMailbox.client.destroyMessagesIn(activeMailbox.session, inTrash, trashMailboxId),
        (deleted) => {
          leaveMessages(deleted, options);
          toast(describeMailDelete(deleted.length));
        },
      );
    await destroyMessages().catch((error: unknown) => {
      log.error("Failed to delete messages", error);
      toast.error(
        mailErrorMessage(error, messageIds.length === 1 ? "Could not delete the message." : "Could not delete the messages."),
      );
    }).finally(() => setIsBusy(false));
  };

  const handleBulkDelete = async (
    messageIds: string[],
    options?: MailAdvanceOptions,
  ) => {
    if (!activeMailbox || messageIds.length === 0) return;
    const trashMailbox = activeMailbox.mailboxes.find(
      (m) => m.role === "trash",
    );
    if (!trashMailbox) {
      toast.error("Trash folder not found.");
      return;
    }
    const inTrash = messageIds.filter((id) => mailMoves.foldersOf(id)?.[trashMailbox.id]);
    if (activeMailbox.selectedMailboxId === trashMailbox.id && inTrash.length > 0) {
      await deletePermanently(inTrash, trashMailbox.id, options);
      return;
    }
    const count = messageIds.length;
    moveOut(
      messageIds,
      {
        id: trashMailbox.id,
        done: count === 1 ? "Moved to trash" : `Moved ${count} to trash`,
        failed: count === 1 ? "Failed to move message to trash." : "Failed to move messages to trash.",
      },
      options,
    );
  };

  const handleDeleteMessage = async (
    messageId?: string,
    options?: MailAdvanceOptions,
  ) => {
    const targetId = messageId ?? openMessageId;
    if (targetId) await handleBulkDelete([targetId], options);
  };

  // Seeds quote the body once, and only a loaded message says which of the user's addresses it reached.
  const selectedMessageBodyPending = !selectedMessageBodyLoaded || !selectedDecryptSettled;
  const reportMissingBody = () => {
    if (!isMessageBodyLoading && !selectedMessageBodyLoaded) toast.error("This message didn't load. Open it again first.");
  };

  const selectedMessageQuoteSource = { text: selectedMessagePlaintext, html: selectedMessageDecryptedHtml };

  const seedMessageReply = (mode: "reply" | "reply-all") => {
    if (!selectedMessage) return;
    if (selectedMessageBodyPending) return reportMissingBody();
    getMailComposeBridge()?.seedReply(
      selectedMessage,
      selectedMessageQuoteSource,
      mode,
    );
  };

  const handleReply = () => seedMessageReply("reply");
  const handleReplyAll = () => seedMessageReply("reply-all");

  /** The files the open mail lists; pictures its text shows already travel inside the quote. */
  const loadForwardedFiles = async (mailbox: ActiveMailboxState): Promise<File[]> => {
    const listed: MailAttachment[] = (
      selectedMessageDecryptedAttachments ?? readableParts.attachments ?? selectedMessage?.attachments ?? []
    ).filter((attachment) => !attachment.shownInline && !attachment.unlisted);
    const loaded = await Promise.all(listed.map((attachment) =>
      loadAttachmentBlob(attachment, mailbox).then(
        ({ blob, filename }) => [new File([blob], filename, { type: attachment.type ?? "" })],
        (error: unknown) => {
          log.error("Failed to load a forwarded file", error);
          toast.error(`Could not attach "${attachment.name?.trim() || "attachment"}". Download it from the original and add it yourself.`);
          return [];
        },
      )));
    // Size limits apply to the re-encoded files.
    return pickOutgoingAttachmentFiles(await prepareOutgoingImageFiles(loaded.flat()), {
      maxBytes: mailbox.mailServerPolicy.limits.maxOutgoingAttachmentBytes,
      onReject: (error) => toast.error(error),
    });
  };

  const handleForward = () => {
    if (!selectedMessage || !activeMailbox) return;
    if (selectedMessageBodyPending) return reportMissingBody();
    getMailComposeBridge()?.seedForward(
      selectedMessage,
      selectedMessageQuoteSource,
      () => loadForwardedFiles(activeMailbox),
    );
  };

  const handleDraftSaved = (input: {
    savedDraftId: string;
    previousDraftId: string | null;
    preview: JmapEmailMessage;
  }) => {
    if (!activeMailbox) return;
    const draftsMailboxId = getDraftsMailboxId(activeMailbox.mailboxes);
    if (!draftsMailboxId) return;

    replaceSavedDraftInMailboxList(queryClient, {
      draftsMailboxId,
      previousDraftId: input.previousDraftId,
      savedDraft: input.preview,
    });

    setActiveMailbox((current) => {
      if (!current) return current;
      if (current.selectedMailboxId !== draftsMailboxId) {
        return current;
      }
      const withoutPrevious = input.previousDraftId
        ? current.messages.filter(
            (message) => message.id !== input.previousDraftId,
          )
        : current.messages.filter(
            (message) => message.id !== input.savedDraftId,
          );
      const hasSaved = withoutPrevious.some(
        (message) => message.id === input.savedDraftId,
      );
      const messages = hasSaved
        ? withoutPrevious.map((message) =>
            message.id === input.savedDraftId ? input.preview : message,
          )
        : [input.preview, ...withoutPrevious];
      return { ...current, messages };
    });
  };

  const handleEditDraft = async (message: JmapEmailMessage) => {
    if (!activeMailbox || openOutgoingDraft(message.id)) return;
    const bridge = getMailComposeBridge();
    if (!bridge) return;
    const opening = { composeSessionId: bridge.getComposeSessionId() };
    openingDraftRef.current = opening;

    let draft = message;
    if (!messageHasLoadedBody(message)) {
      try {
        draft = await fetchMailMessageById(queryClient, {
          client: activeMailbox.client,
          session: activeMailbox.session,
          messageId: message.id,
        });
        mergeMessageIntoMailboxCaches(queryClient, draft);
      } catch (error) {
        log.error("Failed to load draft", error);
        toast.error(mailErrorMessage(error, "Could not open this draft."));
        return;
      }
    }

    let overrides:
      { plaintext?: string | null; html?: string | null } | undefined;
    let truncated: boolean | undefined;
    const encryption = classifyMessageEncryption(draft);
    if (encryption === "inline_pgp" || encryption === "pgp_mime") {
      try {
        const decrypted = await decryptMessageForCompose({
          client: activeMailbox.client,
          session: activeMailbox.session,
          message: draft,
          config,
          editable: true,
        });
        if (isUneditableDraft(decrypted)) {
          toast.error("This draft could not be opened safely here. The saved draft has not been changed.");
          return;
        }
        overrides = { plaintext: quotableText(decrypted), html: decrypted.html };
        truncated = decrypted.truncated;
      } catch (error) {
        log.error("Failed to decrypt draft", error);
        toast.error(mailErrorMessage(error, "Could not decrypt this draft."));
        // An editor without the body would autosave over the encrypted draft, so it stays closed and intact.
        return;
      }
    }

    const draftBodies = extractMessageBodies(draft);
    const draftSizeError = getMailDraftSizeError({ text: overrides?.plaintext ?? draftBodies.text, html: overrides?.html ?? draftBodies.html, truncated: truncated || draftBodies.truncated });
    if (draftSizeError) {
      toast.error(draftSizeError);
      return;
    }
    // A draft that was still loading never replaces what was opened meanwhile.
    if (openingDraftRef.current !== opening || bridge.getComposeSessionId() !== opening.composeSessionId) return;
    setSelectedMessageId(null);
    bridge.seedDraft(draft, overrides);
  };

  const handleDiscardDraft = async (draftId: string) => {
    if (!activeMailbox) return;
    const trashMailboxId = getPrimaryMailboxId(activeMailbox.mailboxes, "trash");
    const isInTrash = trashMailboxId !== null && mailMoves.foldersOf(draftId)?.[trashMailboxId] === true;
    const folderId = isInTrash ? trashMailboxId : getPrimaryMailboxId(activeMailbox.mailboxes, "drafts");
    if (!folderId) return;
    try {
      const left = await activeMailbox.client.destroyMessagesIn(activeMailbox.session, [draftId], folderId);
      if (left.some(({ mailboxIds }) => Object.keys(mailboxIds).length > 0)) {
        toast(describeMailDelete(0));
        return;
      }
      setActiveMailbox((current) => {
        if (!current) return current;
        return {
          ...current,
          messages: current.messages.filter(
            (message) => message.id !== draftId,
          ),
        };
      });
      void queryClient.invalidateQueries({ queryKey: mailQueryKeys.inlineSearches() });
      setSelectedMessageId((current) => (current === draftId ? null : current));
    } catch (error) {
      log.error("Failed to discard draft", error);
      toast.error(mailErrorMessage(error, "Could not discard the draft."));
    }
  };

  const handleQuickReply = async (replyText: string, files: File[] = []) => {
    if (!selectedMessage || !activeMailbox || quickReplySendInFlightRef.current)
      return false;
    if (selectedMessageBodyPending) {
      throw new Error("Wait for the message to finish loading.");
    }
    if (!replyText.trim()) {
      toast.error("Enter a reply message.");
      return false;
    }
    const sender = selectedMessage.from?.[0]?.email ?? "";
    const subject = selectedMessage.subject ?? "";
    const body = quotableText(quotedMailBodies(selectedMessage, selectedMessageQuoteSource));
    const date = formatQuotedMailDate(
      selectedMessage.receivedAt,
      quoteDateOptions,
    );
    const { sender: identity, to: recipients } = resolveQuickReply(selectedMessage, {
      identities: activeMailbox.pickerIdentities,
      accountEmail: activeMailbox.email,
    });
    if (recipients.length === 0) {
      seedMessageReply("reply");
      return false;
    }
    const draftsMailboxId = getPrimaryMailboxId(
      activeMailbox.mailboxes,
      "drafts",
    );
    const sentMailboxId = getPrimaryMailboxId(activeMailbox.mailboxes, "sent");
    const identityId = identity?.id;
    if (!draftsMailboxId || !identityId) {
      toast.error("Missing draft mailbox or sending identity.");
      return false;
    }
    if (quickReplyScopeRef.current?.messageId !== selectedMessage.id) {
      if (quickReplyScopeRef.current) discardMailSendAttempt(quickReplyScopeRef.current.scope);
      quickReplyScopeRef.current = { messageId: selectedMessage.id, scope: `compose:${createMailSendSessionId()}` };
    }
    const sendScope = quickReplyScopeRef.current.scope;
    let outgoing: Awaited<ReturnType<typeof beginOutgoing>> = null;
    let handedOff: () => void;
    const closed = new Promise<boolean>((resolve) => { handedOff = () => resolve(true); });
    quickReplySendInFlightRef.current = true;
    setIsBusy(true);
    const sendReply = async () => {
      const recovery = recoverSend(activeMailbox, sendScope);
      const mailbox = await recovery.run(() => refreshActiveMailboxPolicy(activeMailbox, { force: true }));
      const fromEmail = identity?.email ?? mailbox.email;
      const internalDomain = sendingMailDomain(config);
      const quotedBody = date
        ? `\n\n---\nOn ${date}, ${sender} wrote:\n${body}`
        : "";
      const preparedAttachments = await prepareOutgoingAttachments(files, {
        maxBytes: mailbox.mailServerPolicy.limits.maxOutgoingAttachmentBytes,
      });
      const mimeAttachments =
        preparedAttachments.length > 0
          ? preparedAttachments.map(({ filename, contentType, content }) => ({
              filename,
              contentType,
              content,
            }))
          : undefined;
      const content = { activeMailbox: mailbox, plaintext: `${replyText}${quotedBody}`, mimeAttachments };
      const willEncrypt = shouldEncryptOutgoingMail(recipients, internalDomain);
      const composeSettings = readMailComposeSettings();
      const unanswered = hasUnansweredMailSend(sendScope);
      const { hold } = resolveMailSendHold({
        undoSendSeconds: composeSettings.undoSendSeconds,
        policy: mailbox.mailServerPolicy,
        hasExternalRecipients: !willEncrypt,
        now: Date.now(),
        unanswered,
      });
      const replyContext = buildReplyContext(selectedMessage);
      const snapshot: ComposeDraft = {
        to: recipients.join(", "),
        cc: "",
        bcc: "",
        subject: prefixSubject(subject, "Re:"),
        body: content.plaintext,
        htmlBody: "",
        plainTextMode: true,
        attachments: files,
        replyContext: { ...replyContext, sourceMessage: selectedMessage },
        identityId,
        draftId: null,
        composeMode: "reply",
      };
      const handOff = async () => {
        if (outgoing || quickReplyScopeRef.current?.scope !== sendScope) return;
        if (getActiveE2eeSession() !== encryptionSession) throw new Error("Mail session changed.");
        outgoing = await beginOutgoing(sendScope.slice("compose:".length), snapshot, null);
        if (!outgoing) return;
        quickReplyScopeRef.current = null;
        handedOff();
      };
      const prepared = unanswered ? await describeSubmittedMessage(content, willEncrypt) : await recovery.run(() => resolveOutgoingMessageBody({
        ...content,
        recipients,
        internalDomain,
        sign: composeSettings.signOutgoingMail,
        onRecipientsReady: handOff,
      }));
      if (unanswered) await handOff();
      const {
        textBody,
        encrypted,
        pgpMimeCiphertext,
        pgpMimeMessage,
        signedMimeMessage,
        sentCopyCiphertext,
        contentFingerprint,
        isCurrent: isVaultCurrent,
      } = prepared;
      const isCurrent = () => isMailSendScopeOpen(sendScope) && isVaultCurrent();

      if (!willEncrypt) {
        await recovery.run(() => mailbox.client.ensureEncryptOnAppendDisabled(mailbox.session));
      }

      let attachments: JmapAttachmentInput[] | undefined;
      if (prepared.kind === "plaintext" && preparedAttachments.length > 0) {
        attachments = await uploadPlaintextMailAttachments(prepared, () =>
          runTasksWithConcurrencyLimit(
            preparedAttachments.map(
              (attachment) => () =>
                uploadPlaintextMailAttachments(prepared, () =>
                  recovery.run(() => mailbox.client.uploadPreparedAttachment(
                    mailbox.session,
                    attachment,
                    isCurrent,
                  )),
                ),
            ),
            mailbox.mailServerPolicy.maxConcurrentUploads,
          ),
        );
        validateUploadedAttachmentSet(
          preparedAttachments.map((attachment) => ({
            filename: attachment.filename,
            size: attachment.size,
          })),
          attachments,
        );
      }

      const sendResult = await mailbox.client.sendMessage(mailbox.session, {
        recovery,
        onSubmitting: outgoing?.onSubmitting,
        sendScope,
        contentFingerprint,
        isCurrent: () => isVaultCurrent() && getActiveE2eeSession() === encryptionSession,
        isUiCurrent: () => quickReplyScopeRef.current?.scope === sendScope && isMailSendScopeOpen(sendScope),
        draftsMailboxId,
        sentMailboxId,
        fromEmail,
        fromName: identity?.name ?? null,
        to: recipients,
        subject: prefixSubject(subject, "Re:"),
        textBody,
        identityId,
        attachments,
        pgpMimeCiphertext,
        pgpMimeMessage,
        signedMimeMessage,
        sentCopyCiphertext,
        inReplyTo: replyContext.inReplyTo,
        references: replyContext.references,
        hold,
      });
      completeMailSendAttempt(getPrimaryMailAccountId(mailbox.session), sendScope);
      if (outgoing && !outgoing.current()) return true;
      outgoing?.finish();
      announceRefusedRecipients(sendResult);
      const announceSent = () => announceSend({
        mailbox,
        draftsMailboxId,
        hold,
        sendResult,
        sentMessage: encrypted ? "Encrypted reply sent." : "Reply sent.",
        draft: snapshot,
      });
      if (!outgoing && (quickReplyScopeRef.current?.scope !== sendScope || !isMailSendScopeOpen(sendScope))) {
        announceSent();
        return true;
      }
      const effectiveThreadId =
        sendResult?.threadId ?? replyContext.threadId ?? null;
      appendConversationMessage(
        createOptimisticReplyMessage({
          fromEmail,
          to: recipients,
          subject: prefixSubject(subject, "Re:"),
          textBody: `${replyText}${quotedBody}`,
          sentMailboxId,
          threadId: effectiveThreadId,
          inReplyTo: replyContext.inReplyTo,
          references: replyContext.references,
          attachments,
        }),
      );
      if (effectiveThreadId) {
        loadConversationThread(effectiveThreadId);
      }
      if (!outgoing) quickReplyScopeRef.current = null;
      announceSent();
      return true;
    };
    const result = sendReply().catch((error: unknown) => {
      log.error("Failed to send quick reply", {
        error,
        statusCode:
          error &&
          typeof error === "object" &&
          "statusCode" in error &&
          typeof (error as { statusCode?: unknown }).statusCode === "number"
            ? (error as { statusCode: number }).statusCode
            : undefined,
        attachmentCount: files.length,
        replyLength: replyText.length,
        recipient: sender,
      });
      const shown = isUnconfirmedMailSend(error) ? new Error(UNKNOWN_SUBMISSION_WITHOUT_DRAFT) : error;
      const reason = mailErrorMessage(shown, "Could not send reply.");
      if (outgoing) outgoing.fail(reason);
      else toast.error(reason);
      if (shown instanceof EarlierVersionSentError) announceRefusedRecipients(shown);
      return false;
    });
    return Promise.race([closed, result]).finally(() => {
      quickReplySendInFlightRef.current = false;
      setIsBusy(false);
    });
  };

  const handleDownloadAttachment = async (attachment: MailAttachment) => {
    try {
      const { blob, filename } = await loadAttachmentBlob(attachment, activeMailboxRef.current);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      // Delay revoke so the browser has time to start the download
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (error) {
      log.error("Failed to download attachment", error);
      toast.error("Could not download the attachment.");
    }
  };

  const replaceAttachmentPreview = (next: MailAttachmentPreviewState | null) => {
    const previousUrl = attachmentPreviewUrlRef.current;
    const nextUrl = next && "url" in next ? next.url : null;
    attachmentPreviewUrlRef.current = nextUrl;
    if (previousUrl && previousUrl !== nextUrl) URL.revokeObjectURL(previousUrl);
    setAttachmentPreview(next);
  };

  const handlePreviewAttachment = async (attachment: MailAttachment) => {
    const previewKind = resolveAttachmentPreviewKind(attachment);
    if (!previewKind) {
      toast.error("Could not preview the attachment.");
      return;
    }
    const showPreview = async () => {
      const { blob, filename } = await loadAttachmentBlob(attachment, activeMailboxRef.current);
      if (previewKind === "text") {
        const text = mailTextPreview(await blob.text());
        replaceAttachmentPreview({
          kind: "text",
          name: filename,
          type: attachment.type || blob.type,
          text,
        });
        return;
      }

      const shown = await buildAttachmentPreviewBlob(previewKind, blob);
      const url = URL.createObjectURL(shown);
      replaceAttachmentPreview({
        kind: previewKind,
        name: filename,
        type: shown.type,
        url,
      });
    };
    await showPreview().catch((error: unknown) => {
      log.error("Failed to preview attachment", error);
      toast.error("Could not preview the attachment.");
    });
  };

  const loadAttachmentHoverPreview = async (
    attachment: MailAttachment,
  ): Promise<MailAttachmentHoverPreview | null> => {
    const previewKind = resolveAttachmentPreviewKind(attachment);
    if (!previewKind) {
      return null;
    }

    const cached = attachmentHoverPreviewCacheRef.current.get(attachment);
    if (cached) {
      return cached;
    }

    const { blob } = await loadAttachmentBlob(attachment, activeMailboxRef.current);
    let preview: MailAttachmentHoverPreview;
    if (previewKind === "text") {
      preview = await buildTextAttachmentPreview(blob, attachment.type || blob.type);
    } else {
      const shown = await buildAttachmentPreviewBlob(previewKind, blob);
      const url = URL.createObjectURL(shown);
      attachmentHoverPreviewUrlsRef.current.add(url);
      preview = {
        kind: previewKind,
        url,
        type: shown.type,
      };
    }

    attachmentHoverPreviewCacheRef.current.set(attachment, preview);
    return preview;
  };

  const closeAttachmentPreview = () => replaceAttachmentPreview(null);

  useEffect(() => {
    const hoverPreviewUrls = attachmentHoverPreviewUrlsRef.current;
    const hoverPreviewCache = attachmentHoverPreviewCacheRef.current;
    return () => {
      loadAttachmentBlob.cancel();
      if (attachmentPreviewUrlRef.current) {
        URL.revokeObjectURL(attachmentPreviewUrlRef.current);
        attachmentPreviewUrlRef.current = null;
      }
      for (const url of hoverPreviewUrls) {
        URL.revokeObjectURL(url);
      }
      hoverPreviewUrls.clear();
      hoverPreviewCache.clear();
    };
  }, [loadAttachmentBlob]);

  const handleBulkMove = async (
    messageIds: string[],
    targetMailboxId: string,
    options?: MailMoveOptions,
  ) => {
    if (!activeMailbox || messageIds.length === 0) return;
    const target = activeMailbox.mailboxes.find((m) => m.id === targetMailboxId);
    const name = target ? getMailboxDisplayName(target) : "folder";
    const count = messageIds.length;
    moveOut(
      messageIds,
      {
        id: targetMailboxId,
        done: count === 1 ? `Moved to ${name}` : `Moved ${count} to ${name}`,
        failed: count === 1 ? "Failed to move the message." : "Failed to move messages.",
        ...options?.wording,
      },
      options,
    );
  };

  const handleMoveMessage = async (
    targetMailboxId: string,
    messageId?: string,
    options?: MailMoveOptions,
  ) => {
    const targetId = messageId ?? openMessageId;
    if (targetId) await handleBulkMove([targetId], targetMailboxId, options);
  };

  const handleUntrash = async (
    messageId?: string,
    options?: MailAdvanceOptions,
  ) => {
    if (!activeMailbox) return;
    const inboxMailbox = findInboxMailbox(activeMailbox.mailboxes);
    if (!inboxMailbox) {
      toast.error("Inbox mailbox not found.");
      return;
    }
    await handleMoveMessage(inboxMailbox.id, messageId, options);
  };

  const handleBulkReportSpam = async (
    messageIds: string[],
    options?: MailAdvanceOptions,
  ) => {
    if (!activeMailbox || messageIds.length === 0) return;
    const spamMailbox = findSpamMailbox(activeMailbox.mailboxes);
    if (!spamMailbox) {
      toast.error("Spam folder not found.");
      return;
    }
    const done = messageIds.length === 1 ? "Reported as spam" : `Reported ${messageIds.length} as spam`;
    await handleBulkMove(messageIds, spamMailbox.id, {
      ...options,
      wording: { done, failed: "Failed to report spam." },
    });
  };

  const handleReportSpam = async (
    messageId?: string,
    options?: MailAdvanceOptions,
  ) => {
    const targetId = messageId ?? openMessageId;
    if (!activeMailbox || !targetId) return;
    const currentRole = activeMailbox.mailboxes.find(
      (m) => m.id === activeMailbox.selectedMailboxId,
    )?.role;
    if (isSpamMailboxRole(currentRole)) {
      return;
    }
    await handleBulkReportSpam([targetId], options);
  };

  const handleNotSpam = async (
    messageId?: string,
    options?: MailAdvanceOptions,
  ) => {
    await handleUntrash(messageId, options);
  };

  const handleEmptyMailbox = async () => {
    const mailboxId = activeMailbox?.selectedMailboxId;
    if (!activeMailbox || !mailboxId) return;
    const mailbox = activeMailbox.mailboxes.find((m) => m.id === mailboxId);
    const role = mailbox?.role;
    if (!isTrashMailboxRole(role) && !isSpamMailboxRole(role)) {
      return;
    }

    setIsBusy(true);
    const emptyMailbox = async () => {
      const destroyed = await mailMoves.empty(mailboxId);
      if (destroyed === null) return;
      toast(
        destroyed > 0
          ? `Permanently deleted ${destroyed} ${destroyed === 1 ? "message" : "messages"}.`
          : "Folder is already empty.",
      );
    };
    await emptyMailbox().catch((error: unknown) => {
      log.error("Failed to empty mailbox", error);
      toast.error(mailErrorMessage(error, "Could not empty the folder."));
    }).finally(() => setIsBusy(false));
  };

  const handleReorderMailboxes = async (reordered: JmapMailbox[]) => {
    if (!activeMailbox) return;
    // Stamp each mailbox with its new sortOrder so the mailbox order stays stable
    const withOrder = reordered.map((m, i) => ({ ...m, sortOrder: i }));
    setActiveMailbox((cur) => (cur ? { ...cur, mailboxes: withOrder } : cur));
    const updates = withOrder.map((m) => ({
      id: m.id,
      sortOrder: m.sortOrder ?? 0,
    }));
    try {
      await activeMailbox.client.updateMailboxSortOrders(
        activeMailbox.session,
        updates,
      );
    } catch (error) {
      log.error("Failed to save mailbox order", error);
    }
  };

  const handleRenameMailbox = async (mailboxId: string, name: string) => {
    if (!activeMailbox) throw new Error(MAIL_NOT_READY);
    const mailbox = activeMailbox.mailboxes.find((m) => m.id === mailboxId);
    if (!mailbox || PROTECTED_ROLES.has(mailbox.role?.toLowerCase() ?? ""))
      return;
    const trimmed = name.trim();
    const validationError = validateMailboxName(
      trimmed,
      activeMailbox.mailServerPolicy,
    );
    if (validationError) throw new Error(validationError);
    setActiveMailbox((cur) =>
      cur
        ? {
            ...cur,
            mailboxes: cur.mailboxes.map((m) =>
              m.id === mailboxId ? { ...m, name: trimmed } : m,
            ),
          }
        : cur,
    );
    try {
      await activeMailbox.client.renameMailbox(
        activeMailbox.session,
        mailboxId,
        trimmed,
      );
    } catch (error) {
      log.error("Failed to rename mailbox", error);
      setActiveMailbox((cur) =>
        cur
          ? {
              ...cur,
              mailboxes: cur.mailboxes.map((m) =>
                m.id === mailboxId ? { ...m, name: mailbox.name } : m,
              ),
            }
          : cur,
      );
      throw error;
    }
  };

  const handleCreateMailbox = async (name: string) => {
    if (!activeMailbox) throw new Error(MAIL_NOT_READY);
    const mailbox = await refreshActiveMailboxPolicy(activeMailbox, {
      force: true,
    });
    const validationError = validateMailboxCreate(
      {
        name: name.trim(),
        existingMailboxCount: mailbox.mailboxes.length,
      },
      mailbox.mailServerPolicy,
    );
    if (validationError) throw new Error(validationError);
    setIsBusy(true);
    try {
      const created = await mailbox.client.createMailbox(
        mailbox.session,
        name.trim(),
      );
      setActiveMailbox((cur) =>
        cur ? { ...cur, mailboxes: [...cur.mailboxes, created] } : cur,
      );
      toast(`Mailbox "${name.trim()}" created.`);
    } catch (error) {
      log.error("Failed to create mailbox", error);
      setIsBusy(false);
      throw error;
    }
    setIsBusy(false);
  };

  const handleDeleteMailbox = async (mailboxId: string) => {
    if (!activeMailbox) throw new Error(MAIL_NOT_READY);
    const mailbox = activeMailbox.mailboxes.find((m) => m.id === mailboxId);
    if (!mailbox || PROTECTED_ROLES.has(mailbox.role?.toLowerCase() ?? ""))
      return;
    setIsBusy(true);
    const deleteMailbox = async () => {
      await activeMailbox.client.deleteMailbox(
        activeMailbox.session,
        mailboxId,
      );
      const remaining = activeMailbox.mailboxes.filter(
        (m) => m.id !== mailboxId,
      );
      const newSelectedId =
        activeMailbox.selectedMailboxId === mailboxId
          ? (remaining.find((m) => m.role === "inbox")?.id ??
            remaining[0]?.id ??
            null)
          : activeMailbox.selectedMailboxId;
      setActiveMailbox((cur) =>
        cur
          ? { ...cur, mailboxes: remaining, selectedMailboxId: newSelectedId }
          : cur,
      );
      if (activeMailbox.selectedMailboxId === mailboxId && newSelectedId) {
        await refreshMailboxMessages(newSelectedId);
      }
      toast(`Mailbox "${mailbox.name}" deleted.`);
    };
    await deleteMailbox().catch((error: unknown) => {
      log.error("Failed to delete mailbox", error);
      throw error;
    }).finally(() => setIsBusy(false));
  };

  const handleArchiveMessages = async (
    messageIds: string[],
    options?: MailAdvanceOptions,
  ) => {
    if (!activeMailbox || messageIds.length === 0) return;
    // The first archive creates the folder, and the mail cannot leave before that is done.
    const isFirst = !activeMailbox.mailboxes.some((m) => m.role?.toLowerCase() === "archive");
    if (isFirst) setIsBusy(true);
    const foldersBefore = new Map(messageIds.map((id) => [id, mailFoldersKey(mailMoves.foldersOf(id))]));
    const archive = await activeMailbox.client
      .ensureArchiveMailbox(activeMailbox.session, activeMailbox.mailboxes)
      .catch((error: unknown) => {
        log.error("Failed to create the Archive folder", error);
        toast.error("Could not create the Archive folder.");
        return null;
      });
    if (isFirst) setIsBusy(false);
    if (!archive || activeMailboxRef.current?.session !== activeMailbox.session) return;
    if (!activeMailbox.mailboxes.some((m) => m.id === archive.id)) {
      setActiveMailbox((cur) =>
        cur ? { ...cur, mailboxes: [...cur.mailboxes, archive] } : cur,
      );
    }
    // A shortcut can move or delete the mail while the folder is being created.
    const unmovedIds = messageIds.filter((id) => mailFoldersKey(mailMoves.foldersOf(id)) === foldersBefore.get(id));
    const done = unmovedIds.length === 1 ? "Archived" : `Archived ${unmovedIds.length} messages`;
    await handleBulkMove(unmovedIds, archive.id, {
      ...options,
      wording: { done, failed: "Failed to archive." },
    });
  };

  /** Shows mail as read or unread at once, and puts back what changed when the server refuses it. */
  const markSeen = async (messageIds: string[], seen: boolean) => {
    if (!activeMailbox || messageIds.length === 0) return;
    const { client, session: mailSession } = activeMailbox;
    const unchangedIds = new Set(
      activeMailbox.messages.filter((m) => (m.keywords?.["$seen"] === true) === seen).map((m) => m.id),
    );
    const changedIds = new Set(messageIds.filter((id) => !unchangedIds.has(id)));
    const show = (shown: boolean) => {
      const patch = (messages: JmapEmailMessage[]) =>
        messages.map((m) =>
          changedIds.has(m.id)
            ? withMessageKeywords(m, ({ $seen: _seen, ...keywords }) => (shown ? { ...keywords, $seen: true } : keywords))
            : m,
        );
      setActiveMailbox((cur) => (cur ? { ...cur, messages: patch(cur.messages) } : cur));
      patchThreadCaches(queryClient, patch);
    };
    show(seen);
    const write = () => (seen ? client.bulkMarkAsRead(mailSession, messageIds) : client.bulkMarkAsUnread(mailSession, messageIds));
    await keywordReconciliation
      .trackWrite(messageIds.map((messageId) => ({ messageId, keyword: "$seen", enabled: seen })), write)
      .catch((error: unknown) => {
        log.error("Failed to change the read state", error);
        show(!seen);
        const mail = messageIds.length === 1 ? "the message" : "the messages";
        toast.error(mailErrorMessage(error, `Could not mark ${mail} as ${seen ? "read" : "unread"}.`));
      });
  };
  const handleBulkMarkAsUnread = (messageIds: string[]) => markSeen(messageIds, false);
  const handleBulkMarkAsRead = (messageIds: string[]) => markSeen(messageIds, true);

  const handleMarkMailboxAsRead = async () => {
    const mailboxId = activeMailbox?.selectedMailboxId;
    if (!activeMailbox || !mailboxId) return;
    const unreadIds = new Set(
      activeMailbox.messages
        .filter((m) => !m.keywords?.["$seen"])
        .map((m) => m.id),
    );
    if (unreadIds.size === 0) return;
    const setUnreadSeen = (seen: boolean) => (cur: ActiveMailboxState | null) =>
      cur?.selectedMailboxId === mailboxId
        ? {
            ...cur,
            messages: cur.messages.map((m) =>
              unreadIds.has(m.id)
                ? withMessageKeywords(m, ({ $seen: _seen, ...keywords }) =>
                    seen ? { ...keywords, $seen: true } : keywords,
                  )
                : m,
            ),
          }
        : cur;
    setActiveMailbox(setUnreadSeen(true));
    try {
      await keywordReconciliation.trackWrite(
        [...unreadIds].map((messageId) => ({
          messageId,
          keyword: "$seen",
          enabled: true,
        })),
        () =>
          activeMailbox.client.markMailboxAsRead(
            activeMailbox.session,
            mailboxId,
          ),
      );
    } catch (error) {
      log.error("Failed to mark folder as read", error);
      setActiveMailbox(setUnreadSeen(false));
      toast.error(mailErrorMessage(error, "Could not mark the folder as read."));
    }
  };

  const handleMarkAsUnread = async (messageId?: string) => {
    const targetId = messageId ?? selectedMessageId;
    if (!targetId) return;
    if (targetId === selectedMessageId) {
      manualUnreadWhileOpenRef.current = targetId;
      bumpAutoReadNonce(autoReadNonceRef.current, targetId);
    }
    await markSeen([targetId], false);
  };

  const handleMarkAsRead = async (messageId?: string) => {
    const targetId = messageId ?? selectedMessageId;
    const msg = activeMailbox?.messages.find((m) => m.id === targetId);
    if (!targetId || !msg || msg.keywords?.["$seen"]) return;
    if (targetId === selectedMessageId) {
      manualUnreadWhileOpenRef.current = null;
      bumpAutoReadNonce(autoReadNonceRef.current, targetId);
    }
    await markSeen([targetId], true);
  };

  const applyMailChanges = (accountId: string, result: MailChanges) => {
    const keywordGuard = keywordReconciliation.guardSnapshot(
      accountId,
      result.email.records,
    );
    const email = {
      ...result.email,
      records: mailMoves.trustedRecords(accountId, result.email.records),
    };

    /** The mailbox with this snapshot merged in; unchanged when the snapshot is for another account. */
    const applySync = (
      current: ActiveMailboxState | null,
    ): ActiveMailboxState | null => {
      if (!current) {
        return current;
      }

      const currentAccountId = getPrimaryMailAccountId(current.session);
      if (currentAccountId !== accountId) {
        return current;
      }

      const nextMailboxes = mergeMailboxes(current.mailboxes, result.mailbox);
      const selectedMailboxDestroyed = Boolean(
        current.selectedMailboxId &&
        result.mailbox.destroyed.includes(current.selectedMailboxId),
      );
      const nextSelectedMailboxId = selectedMailboxDestroyed
        ? null
        : current.selectedMailboxId;
      const nextMessages = nextSelectedMailboxId
        ? mergeMessagesForMailbox(
            current.messages,
            nextSelectedMailboxId,
            email,
            keywordGuard,
          )
        : [];

      return {
        ...current,
        mailboxes: nextMailboxes,
        selectedMailboxId: nextSelectedMailboxId,
        messages: nextMessages,
        hasMore: current.hasMore && !selectedMailboxDestroyed,
      };
    };

    // The same pure merge answers whether the open message survives, so the updater has nothing to report back.
    const latest = activeMailboxRef.current;
    const merged = applySync(latest);
    setActiveMailbox(applySync);
    if (merged && latest) {
      const gone = new Set([...latest.messages.map(({ id }) => id), ...email.destroyed]);
      for (const { id } of merged.messages) gone.delete(id);
      setSelectedMessageId((current) => (current && gone.has(current) ? null : current));
    }
  };

  /** Reads the first page of a folder again, or every row `sync` holds, and merges it into the list while that folder is open. */
  const refreshFolder = async (
    mailbox: ActiveMailboxState,
    mailboxId: string,
    sync?: { held: MailMailboxMessagesCache; signal: AbortSignal },
  ) => {
    const accountId = getPrimaryMailAccountId(mailbox.session);
    const isStillOpen = (
      current: ActiveMailboxState | null,
    ): current is ActiveMailboxState =>
      current !== null &&
      current.selectedMailboxId === mailboxId &&
      getPrimaryMailAccountId(current.session) === accountId;
    if (!isStillOpen(activeMailboxRef.current)) return;
    const pageSize = resolveMailboxMessagesPageSize(
      mailbox.mailServerPolicy,
      MAILBOX_MESSAGES_PAGE_SIZE,
    );
    const started = activeMailboxRef.current?.messages ?? mailbox.messages;
    const read = keywordReconciliation.beginRead();
    const page = await mailMoves
      .readSettled(() =>
        refreshHeldMailboxPage(mailbox.client, mailbox.session, mailboxId, sync?.held, pageSize),
      )
      .catch((error: unknown) => {
        keywordReconciliation.endRead(read, []);
        throw error;
      });
    if (!page || sync?.signal.aborted) {
      keywordReconciliation.endRead(read, []);
      return;
    }
    const { messages: refreshed, hasMore } = page;
    const keywordGuard = keywordReconciliation.endRead(
      read,
      refreshed.map((message) => message.id),
    );
    // The page was requested a while ago, so it is merged into the list as it is now and only while this mailbox is still open.
    const mergeInto = (current: JmapEmailMessage[]): MailMailboxMessagesCache => ({
      ...listFromPage(page),
      messages: mergeRefreshedIntoCurrentMessages({ started, current, refreshed, hasMore, keywordGuard }),
    });
    const latest = activeMailboxRef.current;
    if (isStillOpen(latest)) {
      seedMailMessageCache(queryClient, mailboxId, mergeInto(latest.messages));
      listRefreshesRef.current += 1;
      setLoadMoreFailed(false);
      setActiveMailbox((current) =>
        isStillOpen(current) ? { ...current, ...mergeInto(current.messages) } : current,
      );
    }
  };

  const syncOnce = async (signal: AbortSignal) => {
    const mailbox = activeMailboxRef.current;
    const accountId = mailbox ? getPrimaryMailAccountId(mailbox.session) : null;
    if (!mailbox || !accountId) return;
    const { client, session } = mailbox;
    const isOpen = () => !signal.aborted && activeMailboxRef.current?.session === session;
    const since = syncedRef.current?.session === session ? syncedRef.current.states : null;
    const { states, changes } = await readMailSync(client, session, since);
    if (!isOpen()) return;
    if (changes) applyMailChanges(accountId, changes);
    else {
      const held = activeMailboxRef.current?.mailboxes ?? [];
      const mailboxes = await readFolders(client, session);
      if (!isOpen()) return;
      const stored = new Set(mailboxes.map(({ id }) => id));
      const destroyed = held.flatMap(({ id }) => (stored.has(id) ? [] : [id]));
      applyMailChanges(accountId, { email: { records: [], destroyed: [] }, mailbox: { records: mailboxes, destroyed } });
      const shown = activeMailboxRef.current;
      if (shown?.selectedMailboxId && stored.has(shown.selectedMailboxId)) {
        await refreshFolder(mailbox, shown.selectedMailboxId, { held: shown, signal });
      }
      if (!isOpen()) return;
    }
    // Only what is on screen counts as read, so a sync that failed is asked for again in full.
    syncedRef.current = { session, states };
  };

  /** One sync after another; calls made while one waits share it. */
  const syncMail = (): Promise<void> => {
    const queue = syncQueueRef.current;
    if (queue.waiting) return queue.waiting;
    const next = queue.last.then(() => {
      queue.waiting = null;
      return withinSyncLimit(syncOnce);
    });
    queue.waiting = next;
    queue.last = next.catch(() => undefined);
    return next;
  };

  const handleManualRefresh = async () => {
    if (!activeMailbox?.selectedMailboxId || isRefreshing) return;
    const mailboxId = activeMailbox.selectedMailboxId;
    const refresh = async () => {
      await refreshFolder(await refreshActiveMailboxPolicy(activeMailbox, { force: true }), mailboxId);
      await syncMail();
    };
    setIsRefreshing(true);
    await refresh().catch((error: unknown) => {
      log.error("Manual refresh failed", error);
      toast.error(mailErrorMessage(error, "Could not refresh mail."));
    }).finally(() => setIsRefreshing(false));
  };

  const realtimeAccountId = activeMailbox
    ? getPrimaryMailAccountId(activeMailbox.session)
    : null;

  useMailRealtime({
    accountId: realtimeAccountId,
    enabled: Boolean(activeMailbox && session?.user),
    onChange: syncMail,
  });

  const handleDisconnect = async () => {
    loadAttachmentBlob.cancel();
    try {
      await mailCryptoWorkerClient.clear();
    } catch {
      /* best-effort */
    }
    keywordReconciliation.reset();
    mailMoves.reset();
    setActiveMailbox(null);
    setSelectedMessageId(null);
    setSelectedMessagePlaintext(null);
    setSelectedMessageRead(null);
    setSelectedMessageDecryptedHtml(null);
    setSelectedMessageSignatureVerificationState("not_signed");
    setSelectedMessageSenderKeyTrustState(undefined);
    setSelectedMessageDecryptError(null);
    setSelectedMessageIsDecrypting(false);
    clearMailOpenPrefetch();
  };

  useEffect(() => subscribeActiveE2eeSession(() => {
    const current = getActiveE2eeSession();
    const opening = mailboxOpenAttemptRef.current;
    if (opening && opening.session !== current) {
      mailboxOpenAttemptRef.current = null;
      hasAttemptedAutoOpenRef.current = false;
      setAttemptedMailboxOpenEpoch(null);
      setIsBusy(false);
    }
    if (current?.userId === accountUserId) return;
    clearMailOpenPrefetch();
    setActiveMailbox(null);
    setLoginPassword("");
    setSelectedMessageId(null);
    setSelectedMessagePlaintext(null);
    setSelectedMessageDecryptedHtml(null);
    setSelectedMessageRead(null);
    setSelectedMessageSignatureVerificationState("not_signed");
    setSelectedMessageSenderKeyTrustState(undefined);
    setSelectedMessageDecryptError(null);
    setSelectedMessageIsDecrypting(false);
    keywordReconciliation.reset();
    mailMoves.reset();
    setIsBusy(false);
  }), [accountUserId, keywordReconciliation, mailMoves]);

  useUnsavedWorkCheck(
    () => hasOutgoingWork() || composeSendInFlightRef.current || quickReplySendInFlightRef.current || hasUnsentQuickReply() || mailMoves.isMoving(),
  );

  const handleSignOut = async () => {
    const finishNavigation = beginAuthNavigation("/");
    if (!finishNavigation) return;
    await handleDisconnect()
      .then(signOutAndClearLocalState)
      .finally(finishNavigation);
  };

  const patchMessageKeyword = (
    msg: JmapEmailMessage,
    keyword: string,
    enabled: boolean,
  ) => {
    const update = (keywords: Record<string, boolean>) => {
      if (enabled) keywords[keyword] = true;
      else delete keywords[keyword];
      return keywords;
    };
    setActiveMailbox((cur) =>
      cur
        ? {
            ...cur,
            messages: patchMessagesKeywords(cur.messages, msg.id, update),
          }
        : cur,
    );
    patchThreadCaches(queryClient, (cur) =>
      patchMessagesKeywords(cur, msg.id, update),
    );
    setListThreadRelatedMessages((cur) =>
      patchMessagesKeywords(cur, msg.id, update),
    );
    mergeMessageIntoMailboxCaches(
      queryClient,
      withMessageKeywords(msg, update),
    );
  };

  const handleSimpleLoginAction = useSimpleLoginAliasAction({
    activeMailbox,
    patchMessageKeyword,
    trackKeywordWrite: keywordReconciliation.trackWrite,
  });

  const handleUnsubscribe = useMailUnsubscribeAction({
    activeMailbox,
    patchMessageKeyword,
    trackKeywordWrite: keywordReconciliation.trackWrite,
  });

  const handleToggleFlagged = async (messageId?: string) => {
    const targetId = messageId ?? selectedMessageId;
    if (!activeMailbox || !targetId) return;
    const msg =
      activeMailbox.messages.find((m) => m.id === targetId) ??
      listThreadRelatedMessages.find((m) => m.id === targetId) ??
      relatedConversationMessages.find((m) => m.id === targetId) ??
      findCachedMailMessage(queryClient, targetId);
    if (!msg) return;
    const next = !(msg.keywords?.["$flagged"] === true);

    patchMessageKeyword(msg, "$flagged", next);
    try {
      await keywordReconciliation.trackWrite(
        [{ messageId: targetId, keyword: "$flagged", enabled: next }],
        () =>
          activeMailbox.client.toggleFlagged(
            activeMailbox.session,
            targetId,
            next,
          ),
      );
    } catch (error) {
      log.error("Failed to toggle flag", error);
      toast.error(mailErrorMessage(error, "Could not update the star."));
      patchMessageKeyword(msg, "$flagged", !next);
    }
  };

  const handleSetMessageLabel = async (
    messageId: string,
    labelId: string,
    assigned: boolean,
  ) => {
    if (!activeMailbox) return;
    const keywordKey = `label:${labelId}`;
    const msg =
      activeMailbox.messages.find((m) => m.id === messageId) ??
      listThreadRelatedMessages.find((m) => m.id === messageId) ??
      relatedConversationMessages.find((m) => m.id === messageId) ??
      findCachedMailMessage(queryClient, messageId);
    if (!msg) return;

    patchMessageKeyword(msg, keywordKey, assigned);
    try {
      await keywordReconciliation.trackWrite(
        [{ messageId, keyword: keywordKey, enabled: assigned }],
        () =>
          activeMailbox.client.setMessageLabel(
            activeMailbox.session,
            messageId,
            labelId,
            assigned,
          ),
      );
    } catch (error) {
      log.error("Failed to set message label", error);
      toast.error(mailErrorMessage(error, "Could not update the label."));
      patchMessageKeyword(msg, keywordKey, !assigned);
    }
  };

  const saveLabelsToVault = async (
    change: (labels: LabelDef[]) => LabelDef[],
  ) => {
    if (!activeMailbox || !loginPassword) throw new Error(MAIL_NOT_READY);
    const saved = await saveMailVaultLabels({
      opened: {
        vault: activeMailbox.unlockedVault,
        passphrase: loginPassword,
        stored: activeMailbox.storedVault,
      },
      change,
      accountUserId: session?.user?.id,
    }).catch((error: unknown) => {
      log.error("Failed to save labels", error);
      throw error;
    });
    setActiveMailbox((cur) =>
      cur
        ? { ...cur, unlockedVault: saved.vault, storedVault: saved.stored }
        : cur,
    );
  };

  const handleCreateLabel = async (
    name: string,
    color: string,
  ): Promise<LabelDef> => {
    const newLabel: LabelDef = { id: crypto.randomUUID(), name, color };
    await saveLabelsToVault((labels) => [...labels, newLabel]);
    return newLabel;
  };

  const handleDeleteLabel = (labelId: string) =>
    saveLabelsToVault((labels) =>
      labels.filter((label) => label.id !== labelId),
    );

  const handleUpdateLabel = (
    labelId: string,
    updates: { name: string; color: string },
  ) =>
    saveLabelsToVault((labels) =>
      labels.map((label) =>
        label.id === labelId
          ? { ...label, name: updates.name, color: updates.color }
          : label,
      ),
    );

  const composeMailPolicy =
    activeMailbox?.mailServerPolicy ??
    resolveMailServerPolicy({ configPolicy: config?.serverLimits ?? null });
  const composeScheduling = {
    maxDelayedSendSeconds: composeMailPolicy.maxDelayedSendSeconds,
    internalDomain: config?.defaultDomain ?? null,
    timezone: resolveTimezone(settings?.timezone),
    timeFormat,
    weekStartsOn: ((settings?.weekStartDay ?? 1) % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6,
  };

  const user = session?.user
    ? {
        name: session.user.name ?? "User",
        email: session.user.email ?? "",
        avatar: resolveAvatarUrl(session.user.image),
      }
    : null;

  const cachedThreadMessages = (threadId: string) =>
    queryClient.getQueryData<JmapEmailMessage[]>(mailQueryKeys.threadMessages(threadId));
  const loadThreadMessages = async (threadId: string) => {
    const mailbox = activeMailboxRef.current;
    if (!mailbox) return [];
    const messages = await fetchThreadMessages(queryClient, mailbox, threadId);
    queryClient.setQueryData(mailQueryKeys.threadMessages(threadId), messages);
    return messages;
  };

  // The reader opens only once the thread's earlier messages, the body and its decryption are in, so it never shows half loaded.
  const isSelectedConversationReady =
    selectedMessage !== null &&
    !conversationThreadQuery.isLoading &&
    !conversationPreviewsLoading &&
    (selectedMessageBodyLoaded ? selectedDecryptSettled : bodySettledFor === selectedMessage.id);

  let selectedMessageReadState: MailReadState = "pending";
  if (
    !isMessageBodyLoading &&
    selectedMessageRead &&
    selectedMessage &&
    selectedMessageRead.messageId === selectedMessage.id
  ) {
    selectedMessageReadState = selectedMessageRead.state;
  }

  let retryMessageBody: (() => void) | undefined;
  if (selectedMessage && !selectedMessageBodyLoaded && bodyFailedFor === selectedMessage.id) {
    retryMessageBody = () => {
      failedBodyRef.current = null;
      setBodyLoadAttempt((attempt) => attempt + 1);
    };
  } else if (selectedMessage && selectedMessageBodyLoaded && sourceFailedFor === selectedMessage.id) {
    retryMessageBody = () => setSourceAttempt((attempt) => attempt + 1);
  }

  return {
    session,
    isSessionPending,
    quoteDateOptions,
    config,
    isBusy,
    mailboxStatus,
    isMailboxStatusLoading,
    hasAttemptedMailboxOpen,
    mailboxOpenFailed,
    mailboxOpenFailureDetail:
      configError instanceof UntrustedMailDomainError ? configError.message : undefined,
    mailboxProbe,
    retryOpenMailbox,
    activeMailbox: encryptionUnlocked ? activeMailbox : null,
    composeMailPolicy,
    composeScheduling,
    listThreadRelatedMessages,
    cachedThreadMessages,
    loadThreadMessages,
    selectedMessage,
    selectedMessageId,
    setSelectedMessageId: handleSelectMessageId,
    openMessageById,
    selectedConversationMessages,
    conversationDecryptedPreviews,
    conversationAttachments,
    isSelectedConversationReady,
    isMessageBodyLoading,
    retryMessageBody,
    loadConversationThread,
    setSelectedConversationMessageId: handleSelectConversationMessageId,
    selectedMessagePlaintext: readableParts.text ?? selectedMessagePlaintext,
    selectedMessageDecryptedHtml: readableParts.html ?? selectedMessageDecryptedHtml,
    selectedMessageDecryptedAttachments: selectedMessageDecryptedAttachments ?? readableParts.attachments,
    attachmentPreview,
    selectedMessageSignatureVerificationState,
    selectedMessageSenderKeyTrustState,
    reviewSelectedSigner: selectedMessageReadState === "decrypted" ? selectedMessageRead?.reviewSigner : undefined,
    selectedMessageDecryptError,
    selectedMessageIsDecrypting,
    selectedMessageReadState,
    isPaletteOpen,
    setIsPaletteOpen,
    refreshMailboxMessages,
    isInMailbox: mailMoves.isInMailbox,
    readSettled: mailMoves.readSettled,
    loadMoreMessages,
    hasMoreMessages: activeMailbox?.hasMore ?? false,
    isLoadingMore,
    loadMoreFailed,
    handleManualRefresh,
    isRefreshing,
    handleSignIn,
    handleSendMessage,
    handleComposeImageUpload,
    handleDeleteMessage,
    handleReply,
    handleReplyAll,
    handleForward,
    handleEditDraft,
    handleDiscardDraft,
    handleDraftSaved,
    handleQuickReply,
    handlePreviewAttachment,
    loadAttachmentHoverPreview,
    handleDownloadAttachment,
    closeAttachmentPreview,
    handleUntrash,
    handleReportSpam,
    handleNotSpam,
    handleBulkReportSpam,
    handleEmptyMailbox,
    handleMoveMessage,
    handleCreateMailbox,
    handleDeleteMailbox,
    handleRenameMailbox,
    handleReorderMailboxes,
    handleMarkAsUnread,
    handleMarkAsRead,
    handleBulkDelete,
    handleBulkMove,
    handleArchiveMessages,
    handleBulkMarkAsUnread,
    handleBulkMarkAsRead,
    handleMarkMailboxAsRead,
    handleToggleFlagged,
    handleSetMessageLabel,
    handleSimpleLoginAction,
    handleUnsubscribe,
    handleCreateLabel,
    handleDeleteLabel,
    handleUpdateLabel,
    labels: activeMailbox?.unlockedVault.labels ?? [],
    handleDisconnect,
    handleSignOut,
    user,
    mailboxEmail,
    accountEmail,
    accountDisplayName,
    conversationSourceMessages,
  };
}
