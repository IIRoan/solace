"use client";

import { useMailFileSearch } from "@workspace/calendar-client/use-mail-files";
import { useListedMailFiles } from "@/hooks/use-conversation-decrypted-previews";
import { useMailboxSearch } from "@/hooks/use-mailbox-search";
import {
  hasMailSearchConditions,
  isInSpam,
  liftMailSearchOperators,
  listableSender,
  mergeMailSearchFilters,
  parseMailSearchQuery,
  privateSearchCoverageText,
  rememberRecentMailSearch,
  resolveMailAutoAdvanceTarget,
  resolveMailSearchScope,
  type MailSearchFilterCondition,
} from "@workspace/calendar-core";

import {
  useEffect,
  useReducer,
  useRef,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { toast } from "@workspace/ui/lib/toast";
import { canArchiveFromMailboxRole, mailErrorMessage, mayHoldMailFile, messageHasVisibleAttachments } from "@workspace/calendar-core";
import { createLogger } from "@workspace/logger";
import { useIsMobile } from "@workspace/ui/hooks";
import { useMailApp } from "@/hooks/use-mail-app";
import { useMailUrlSync } from "@/hooks/use-mail-url-sync";
import { useSettings } from "@/hooks/use-settings";
import { useUserTimeFormat } from "@/hooks/use-user-time-format";
import { useMailKeyboardShortcuts } from "@/hooks/use-mail-keyboard-shortcuts";
import { useMailListSettings } from "@/lib/mail/mail-list-settings";
import {
  hasActiveFilters,
  mergeInlineSearchResults,
} from "@/lib/mail/mail-search-filter";
import { getMailComposeBridge, registerComposeCloseActions } from "./mail-compose-bridge";
import { useMailComposeChrome } from "./mail-compose-context";
import type { JmapEmailMessage, JmapMailbox } from "@/lib/mail/types";
import { useRefreshGesture } from "@/hooks/use-refresh-gesture";
import { getDraftsMailboxId, isDraftMessage } from "@/lib/mail/draft-utils";
import { useScheduledMailSends } from "@/hooks/use-scheduled-mail-sends";
import { canEmptyMailboxRole, getMailboxDisplayName } from "@/lib/mail/mail-mailbox-roles";
import {
  applyMailListViewFilter,
  initialMailAppListChromeState,
  mailAppListChromeReducer,
  type MailAppListChromeAction,
  type MailAppListChromeState,
} from "./mail-app-list-chrome-state";

const log = createLogger("mail-app-content-controller");

function resolveArchiveOpenMessage(
  mailboxes: readonly JmapMailbox[] | undefined,
  currentMailboxId: string | null,
  messageId: string | null,
  archive: (messageIds: string[]) => Promise<void>,
) {
  const role = mailboxes?.find((mailbox) => mailbox.id === currentMailboxId)?.role;
  if (!messageId || !canArchiveFromMailboxRole(role)) return undefined;
  return () =>
    void archive([messageId]).catch((error: unknown) =>
      log.error("Failed to archive message", error),
    );
}

export type MailAppContentController = ReturnType<
  typeof useMailAppContentController
>;

export function useMailAppContentController(
  mail: ReturnType<typeof useMailApp>,
) {
  const {
    isComposeOpen,
    setIsComposeOpen,
    isFullCompose,
    setIsFullCompose,
    dismissCompose,
    composeSessionId,
    requestComposeClose,
  } = useMailComposeChrome();
  const composeActive = isComposeOpen || isFullCompose;
  const {
    session,
    isBusy,
    isMailboxStatusLoading,
    hasAttemptedMailboxOpen,
    activeMailbox,
    composeMailPolicy,
    composeScheduling,
    listThreadRelatedMessages,
    selectedMessage,
    selectedMessageId,
    setSelectedMessageId,
    openMessageById,
    selectedConversationMessages,
    isSelectedConversationReady,
    isMessageBodyLoading,
    retryMessageBody,
    setSelectedConversationMessageId,
    selectedMessagePlaintext,
    selectedMessageDecryptedHtml,
    selectedMessageDecryptedAttachments,
    attachmentPreview,
    selectedMessageSignatureVerificationState,
    selectedMessageSenderKeyTrustState,
    reviewSelectedSigner,
    selectedMessageDecryptError,
    selectedMessageIsDecrypting,
    selectedMessageReadState,
    conversationDecryptedPreviews,
    conversationAttachments,
    isPaletteOpen,
    setIsPaletteOpen,
    refreshMailboxMessages,
    isInMailbox,
    readSettled,
    handleManualRefresh,
    isRefreshing,
    loadMoreMessages,
    hasMoreMessages,
    isLoadingMore,
    loadMoreFailed,
    handleSendMessage,
    handleComposeImageUpload,
    handleDeleteMessage: deleteMessage,
    handleReply,
    handleReplyAll,
    handleForward,
    handleEditDraft,
    handleDiscardDraft,
    handleQuickReply,
    handlePreviewAttachment,
    loadAttachmentHoverPreview,
    handleDownloadAttachment,
    closeAttachmentPreview,
    handleMoveMessage: moveMessage,
    handleUntrash: untrashMessage,
    handleReportSpam: reportSpam,
    handleNotSpam: markNotSpam,
    handleBulkReportSpam: bulkReportSpam,
    handleEmptyMailbox,
    handleCreateMailbox,
    handleDeleteMailbox,
    handleRenameMailbox,
    handleReorderMailboxes,
    handleMarkAsUnread,
    handleMarkAsRead,
    handleBulkDelete: bulkDelete,
    handleBulkMove: bulkMove,
    handleArchiveMessages: archiveMessages,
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
    labels,
    handleSignOut,
    user,
    accountEmail,
    accountDisplayName,
  } = mail;

  useRefreshGesture({
    enabled: Boolean(activeMailbox && session?.user),
    onRefresh: () =>
      void handleManualRefresh().catch((error) =>
        toast.error(mailErrorMessage(error, "Could not refresh mail. Check your connection and try again.")),
      ),
  });

  const { settings } = useSettings();
  const timeFormat = useUserTimeFormat();
  const scheduled = useScheduledMailSends(
    activeMailbox ? { client: activeMailbox.client, session: activeMailbox.session } : null,
    session?.user?.id ?? null,
    activeMailbox ? getDraftsMailboxId(activeMailbox.mailboxes) : null,
  );
  const scheduledSendAtById = new Map(scheduled.sends.map((send) => [send.emailId, send.sendAt]));
  const [listChrome, dispatchListChrome] = useReducer(
    mailAppListChromeReducer,
    initialMailAppListChromeState,
  );
  const {
    paletteInitialView,
    mailListSearch,
    debouncedMailListSearch,
    advancedFilters,
    filterPanelExpanded,
    emptyFolderOpen,
    senderListRequest,
    recentSearches,
    listViewFilter,
    activeLabelId,
  } = listChrome;
  const isMobile = useIsMobile();
  const editingDraftIdRef = useRef<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const patchListChrome = (patch: Partial<MailAppListChromeState>) => {
    dispatchListChrome({ type: "patch", patch });
  };

  useEffect(() => {
    const timer = setTimeout(
      () =>
        dispatchListChrome({
          type: "patch",
          patch: { debouncedMailListSearch: mailListSearch },
        }),
      300,
    );
    return () => clearTimeout(timer);
  }, [mailListSearch]);

  const mailboxId = activeMailbox?.selectedMailboxId ?? null;

  const trimmedMailListSearch = mailListSearch.trim();
  // Clearing the box ends the search at once; only typing waits for the debounce.
  const trimmedDebouncedMailListSearch = trimmedMailListSearch
    ? debouncedMailListSearch.trim()
    : "";
  const hasAdvancedFilters = hasActiveFilters({
    text: advancedFilters.text,
    conditions: advancedFilters.conditions,
  });
  // Folder and label names resolve here on the device; only ids reach the search.
  const searchContext = { mailboxes: activeMailbox?.mailboxes ?? [], labels };
  const parsedSearch = parseMailSearchQuery(trimmedDebouncedMailListSearch, searchContext);
  const typedOperators = hasMailSearchConditions(parsedSearch);
  // Unusable operators are dropped rather than searched as words.
  const searchText =
    typedOperators || parsedSearch.unresolved
      ? parsedSearch.text
      : trimmedDebouncedMailListSearch;
  const searchFilters = typedOperators
    ? mergeMailSearchFilters(advancedFilters, parsedSearch.filters)
    : hasAdvancedFilters
      ? advancedFilters
      : null;
  const searchUiActive = Boolean(trimmedMailListSearch) || hasAdvancedFilters;
  const searchActive = Boolean(searchText) || searchFilters !== null;
  const isSearchDebouncing =
    Boolean(trimmedMailListSearch) &&
    trimmedMailListSearch !== trimmedDebouncedMailListSearch;

  const {
    data: serverSearchResults,
    isFetching: isSearching,
    isError: isSearchError,
    refetch: retrySearch,
  } = useMailboxSearch(
    searchActive && activeMailbox && mailboxId
      ? {
          client: activeMailbox.client,
          session: activeMailbox.session,
          mailboxId,
          text: searchText,
          filters: searchFilters,
          timezone: settings?.timezone,
          limit: 40,
        }
      : null,
    readSettled,
  );

  const showSearchLoadingState =
    searchUiActive &&
    (isSearchDebouncing ||
      (searchActive &&
        isSearching &&
        serverSearchResults === undefined));

  const searchFailed =
    isSearchError && searchActive && !isSearchDebouncing && serverSearchResults === undefined;

  const searchScope = mailboxId ? resolveMailSearchScope(mailboxId, searchFilters) : null;
  const foundMessages = serverSearchResults?.messages.filter((message) =>
    isInMailbox(message.id, searchScope),
  );
  const listSourceMessages: JmapEmailMessage[] =
    searchUiActive || searchActive
      ? foundMessages === undefined
        ? []
        : searchText && !typedOperators
          ? mergeInlineSearchResults(
              foundMessages,
              activeMailbox?.messages ?? [],
              searchText,
            )
          : foundMessages
      : (activeMailbox?.messages ?? []);

  const asksForFiles = searchFilters?.conditions.some((condition) => condition.hasAttachment && !condition.negated) ?? false;
  const { files: knownFiles, isReading } = useListedMailFiles(activeMailbox, listSourceMessages, listViewFilter === "attachments" || asksForFiles);
  const filteredListMessages = applyMailListViewFilter(
    asksForFiles ? listSourceMessages.filter((message) => mayHoldMailFile(message, knownFiles)) : listSourceMessages,
    listViewFilter,
    activeLabelId,
    knownFiles,
  );
  const fileSearch = useMailFileSearch({
    enabled: listViewFilter === "attachments" && !searchActive && !searchUiActive,
    scope: `${mailboxId} ${activeLabelId}`,
    listed: listSourceMessages.length,
    found: filteredListMessages.filter((message) => messageHasVisibleAttachments(message, knownFiles.get(message.id))).length,
    isReading,
  });

  const messages: JmapEmailMessage[] = activeMailbox?.messages ?? [];

  const selectedIsDraft = Boolean(
    selectedMessage &&
      activeMailbox &&
      isDraftMessage(selectedMessage, mailboxId, activeMailbox.mailboxes),
  );

  const handleDismissCompose = () => {
    dismissCompose();
    editingDraftIdRef.current = null;
    // A selected draft has no reader view, so drop it; any other open message stays in the reader.
    if (selectedIsDraft) setSelectedMessageId(null);
  };

  const closeComposeThen = (action: () => void) => {
    if (!composeActive) {
      action();
      return;
    }
    if (requestComposeClose(action)) {
      handleDismissCompose();
      action();
    }
  };

  const performSelectMessage = (id: string | null) => {
    if (!id) {
      editingDraftIdRef.current = null;
      setSelectedMessageId(null);
      return;
    }

    const message =
      filteredListMessages.find((entry) => entry.id === id) ??
      messages.find((entry) => entry.id === id) ??
      listThreadRelatedMessages.find((entry) => entry.id === id);

    if (
      message &&
      activeMailbox &&
      isDraftMessage(message, mailboxId, activeMailbox.mailboxes)
    ) {
      if (editingDraftIdRef.current === id && isFullCompose) {
        return;
      }
      editingDraftIdRef.current = id;
      void handleEditDraft(message).catch((error) =>
        log.error("Failed to open draft", error),
      );
      return;
    }

    editingDraftIdRef.current = null;
    void openMessageById(id, message ?? undefined).catch((error) =>
      log.error("Failed to open message", error),
    );
  };

  const handleSelectMessage = (id: string | null) => {
    // Opening a result is what makes a typed search worth offering again.
    if (id && trimmedMailListSearch) {
      patchListChrome({ recentSearches: rememberRecentMailSearch(recentSearches, trimmedMailListSearch) });
    }
    closeComposeThen(() => performSelectMessage(id));
  };

  useEffect(() => {
    registerComposeCloseActions({
      dismiss: handleDismissCompose,
      discardDraft: (draftId) => {
        void handleDiscardDraft(draftId).catch((error) =>
          log.error("Failed to discard draft", error),
        );
      },
      openDraft: (draftId) => {
        closeComposeThen(() => {
          editingDraftIdRef.current = draftId;
          void handleEditDraft({ id: draftId }).catch((error) =>
            log.error("Failed to open draft", error),
          );
        });
      },
    });
    return () => registerComposeCloseActions(null);
  });

  const handleSelectMailbox = (mailboxIdToSelect: string) => {
    closeComposeThen(() => {
      patchListChrome({ activeLabelId: null });
      void refreshMailboxMessages(mailboxIdToSelect).catch((error) =>
        log.error("Failed to load mailbox messages", error),
      );
    });
  };

  const handleOpenCompose = () => {
    closeComposeThen(() => getMailComposeBridge()?.openNewCompose());
  };

  const selectedIndex = filteredListMessages.findIndex(
    (m) => m.id === selectedMessageId,
  );
  const hasPrev = selectedIndex > 0;
  const hasNext =
    selectedIndex >= 0 && selectedIndex < filteredListMessages.length - 1;

  const handleNavigatePrev = () => {
    const previous = hasPrev ? filteredListMessages[selectedIndex - 1] : undefined;
    if (previous) handleSelectMessage(previous.id);
  };
  const handleNavigateNext = () => {
    const next = hasNext ? filteredListMessages[selectedIndex + 1] : undefined;
    if (next) handleSelectMessage(next.id);
  };

  const { settings: listSettings } = useMailListSettings();

  const messageOnScreen = selectedMessage ? [selectedMessage.id] : [];
  /** Skips what is removed, which without ids is the message on screen, also when it was picked inside a conversation. */
  const advanceAfter = (removedIds: readonly string[] = messageOnScreen) => ({
    advanceTo: resolveMailAutoAdvanceTarget(
      filteredListMessages.map((message) => message.id),
      removedIds,
      selectedMessageId ?? "",
      listSettings.autoAdvance,
    ),
  });
  const handleDeleteMessage = (messageId?: string) =>
    deleteMessage(messageId, advanceAfter());
  const handleMoveMessage = (targetMailboxId: string, messageId?: string) =>
    moveMessage(targetMailboxId, messageId, advanceAfter());
  const handleUntrash = (messageId?: string) =>
    untrashMessage(messageId, advanceAfter());
  const handleReportSpam = (messageId?: string) =>
    reportSpam(messageId, advanceAfter());
  const handleNotSpam = (messageId?: string) =>
    markNotSpam(messageId, advanceAfter());
  const senderListActionFor = (message: JmapEmailMessage) => {
    const email = listableSender(message.from, [
      accountEmail,
      activeMailbox?.email,
      ...(activeMailbox?.pickerIdentities ?? []).map((identity) => identity.email),
    ]);
    if (!email) return undefined;
    const inSpam = isInSpam(message, activeMailbox?.mailboxes ?? []);
    return () => patchListChrome({ senderListRequest: { email, inSpam } });
  };
  const handleBulkDelete = (messageIds: string[]) =>
    bulkDelete(messageIds, advanceAfter(messageIds));
  const handleBulkMove = (messageIds: string[], targetMailboxId: string) =>
    bulkMove(messageIds, targetMailboxId, advanceAfter(messageIds));
  const handleBulkReportSpam = (messageIds: string[]) =>
    bulkReportSpam(messageIds, advanceAfter(messageIds));
  const handleArchiveMessages = (messageIds: string[]) =>
    archiveMessages(messageIds, advanceAfter(messageIds));

  const handleCloseMessage = () => {
    if (selectedIsDraft) {
      handleDismissCompose();
      return;
    }
    setSelectedMessageId(null);
  };

  useMailUrlSync({
    activeMailbox,
    selectedMessageId,
    onSelectMailbox: handleSelectMailbox,
    onSelectMessageId: setSelectedMessageId,
    openMessageById: (id) => {
      handleSelectMessage(id);
    },
  });

  const currentMailboxId = activeMailbox?.selectedMailboxId ?? null;
  const isInitialMailboxMountRef = useRef(true);
  useEffect(() => {
    if (isInitialMailboxMountRef.current) {
      isInitialMailboxMountRef.current = false;
      return;
    }
    dispatchListChrome({ type: "resetMailboxFilters" });
  }, [currentMailboxId]);

  const handleArchive = resolveArchiveOpenMessage(
    activeMailbox?.mailboxes,
    currentMailboxId,
    selectedMessage?.id ?? selectedMessageId,
    handleArchiveMessages,
  );

  useMailKeyboardShortcuts(
    {
      navigatePrev: handleNavigatePrev,
      navigateNext: handleNavigateNext,
      reply: () => handleReply(),
      replyAll: () => handleReplyAll(),
      forward: () => handleForward(),
      archive: () => handleArchive?.(),
      deleteMessage: () =>
        void handleDeleteMessage().catch((error) =>
          log.error("Failed to delete message", error),
        ),
      toggleFlagged: () =>
        void handleToggleFlagged(selectedMessage?.id).catch((error) =>
          log.error("Failed to toggle flagged", error),
        ),
      toggleReadUnread: () => {
        if (selectedMessage?.keywords?.["$seen"]) {
          void handleMarkAsUnread().catch((error) =>
            log.error("Failed to mark message as unread", error),
          );
        } else {
          void handleMarkAsRead().catch((error) =>
            log.error("Failed to mark message as read", error),
          );
        }
      },
      markAsRead: () =>
        void handleMarkAsRead().catch((error) =>
          log.error("Failed to mark message as read", error),
        ),
      markAsUnread: () =>
        void handleMarkAsUnread().catch((error) =>
          log.error("Failed to mark message as unread", error),
        ),
      compose: () => handleOpenCompose(),
      refresh: () =>
        void handleManualRefresh().catch((error) =>
          toast.error(mailErrorMessage(error, "Could not refresh mail. Check your connection and try again.")),
        ),
      closeMessage: handleCloseMessage,
      // The shortcut's keydown is already prevented, so focusing now types no "/".
      focusSearch: () => {
        if (!isMobile) searchInputRef.current?.focus({ preventScroll: true });
      },
    },
    Boolean(activeMailbox) && listSettings.keyboardShortcutsEnabled,
  );

  const isOverlayLoading =
    isMailboxStatusLoading ||
    (isBusy && !activeMailbox) ||
    Boolean(session?.user && !activeMailbox && !hasAttemptedMailboxOpen);

  const selectedMailbox =
    activeMailbox?.mailboxes.find(
      (m) => m.id === activeMailbox.selectedMailboxId,
    ) ?? null;
  const canEmptyFolder =
    Boolean(activeMailbox?.messages.length) &&
    canEmptyMailboxRole(selectedMailbox?.role);
  const emptyFolderLabel = selectedMailbox?.role?.toLowerCase() === "trash"
    ? "Empty trash"
    : "Empty spam";
  // A label view lists only part of the folder, so marking the whole folder from it would surprise.
  const canMarkFolderRead =
    !activeLabelId &&
    Boolean(activeMailbox?.messages.some((m) => !m.keywords?.["$seen"]));

  const showMobileDetailPane =
    isMobile &&
    (isFullCompose || (Boolean(selectedMessageId) && !selectedIsDraft));
  const selectedMailboxName = selectedMailbox
    ? getMailboxDisplayName(selectedMailbox)
    : "Inbox";

  const clearListSearch = () => {
    patchListChrome({
      mailListSearch: "",
      debouncedMailListSearch: "",
      advancedFilters: { text: undefined, conditions: [] },
      filterPanelExpanded: false,
    });
  };

  const handlePaletteOpenChange = (open: boolean) => {
    setIsPaletteOpen(open);
    if (!open) {
      patchListChrome({ paletteInitialView: undefined });
    }
  };

  const handleOpenMailboxesPalette = () => {
    patchListChrome({ paletteInitialView: "mailboxes" });
    setIsPaletteOpen(true);
  };

  const handleOpenScheduledPalette = () => {
    patchListChrome({ paletteInitialView: "scheduled" });
    setIsPaletteOpen(true);
  };

  const handleOpenLabelsPalette = () => {
    patchListChrome({ paletteInitialView: "labels" });
    setIsPaletteOpen(true);
  };

  const handleSelectLabel = (labelId: string) => {
    patchListChrome({
      activeLabelId: activeLabelId === labelId ? null : labelId,
    });
  };

  const handleSearchEnter = () => {
    const remembered = rememberRecentMailSearch(recentSearches, mailListSearch);
    if (!hasMailSearchConditions(parseMailSearchQuery(mailListSearch, searchContext))) {
      patchListChrome({ debouncedMailListSearch: mailListSearch, recentSearches: remembered });
      return;
    }
    const lifted = liftMailSearchOperators(mailListSearch, advancedFilters, searchContext);
    patchListChrome({
      mailListSearch: lifted.text,
      debouncedMailListSearch: lifted.text,
      advancedFilters: lifted.filters,
      recentSearches: remembered,
    });
  };

  const handleUseRecentSearch = (query: string) => {
    patchListChrome({ mailListSearch: query, debouncedMailListSearch: query });
  };

  const handleAddSearchCondition = (condition: MailSearchFilterCondition) => {
    patchListChrome({
      advancedFilters: { ...advancedFilters, conditions: [...advancedFilters.conditions, condition] },
    });
  };

  const handleSearchAddress = (email: string) => {
    patchListChrome({
      mailListSearch: "",
      debouncedMailListSearch: "",
      advancedFilters: { conditions: [{ from: email }] },
    });
  };

  const handleSearchInputChange = (value: string) => {
    if (value.trim() === "") {
      patchListChrome({
        mailListSearch: "",
        debouncedMailListSearch: "",
      });
      return;
    }
    patchListChrome({ mailListSearch: value });
  };

  const handleSearchInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      handleSearchEnter();
    } else if (event.key === "Escape") {
      event.currentTarget.blur();
    }
  };

  const handleExpandCompose = () => {
    setIsComposeOpen(false);
    setIsFullCompose(true);
  };

  return {
    mail,
    composeSessionId,
    isComposeOpen,
    isFullCompose,
    isBusy,
    isRefreshing,
    isMobile,
    isOverlayLoading,
    isSearching,
    searchActive,
    searchUiActive,
    searchCoverageText:
      searchActive && serverSearchResults?.coverage
        ? privateSearchCoverageText(serverSearchResults.coverage)
        : searchActive && asksForFiles && serverSearchResults && serverSearchResults.matchCount >= serverSearchResults.limit
          ? `Only the newest ${serverSearchResults.limit} matches were checked for attachments. Add words or dates to narrow the search.`
          : null,
    fileSearch,
    searchIssues: parsedSearch.issues,
    isSearchDebouncing,
    showSearchLoadingState,
    retryFailedSearch: searchFailed ? () => retrySearch() : undefined,
    showMobileDetailPane,
    selectedIsDraft,
    selectedMessage,
    selectedMessageId,
    selectedConversationMessages,
    isSelectedConversationReady,
    isMessageBodyLoading,
    retryMessageBody,
    selectedMessagePlaintext,
    selectedMessageDecryptedHtml,
    selectedMessageDecryptedAttachments,
    selectedMessageSignatureVerificationState,
    selectedMessageSenderKeyTrustState,
    reviewSelectedSigner,
    selectedMessageDecryptError,
    selectedMessageIsDecrypting,
    selectedMessageReadState,
    conversationDecryptedPreviews,
    conversationAttachments,
    attachmentPreview,
    activeMailbox,
    composeMailPolicy,
    composeScheduling,
    scheduledSendCount: scheduled.sends.length,
    scheduledSendAtById,
    handleOpenScheduledPalette,
    listThreadRelatedMessages,
    cachedThreadMessages: mail.cachedThreadMessages,
    loadThreadMessages: mail.loadThreadMessages,
    filteredListMessages,
    labels,
    timeFormat,
    timezone: settings?.timezone,
    listSettings,
    user,
    accountEmail,
    accountDisplayName,
    isPaletteOpen,
    paletteInitialView,
    mailListSearch,
    debouncedMailListSearch,
    advancedFilters,
    filterPanelExpanded,
    emptyFolderOpen,
    senderListRequest,
    recentSearches,
    listViewFilter,
    activeLabelId,
    searchInputRef: searchInputRef as RefObject<HTMLInputElement>,
    dispatchListChrome: dispatchListChrome as (
      action: MailAppListChromeAction,
    ) => void,
    patchListChrome,
    selectedMailbox,
    selectedMailboxName,
    canEmptyFolder,
    emptyFolderLabel,
    canMarkFolderRead,
    hasPrev,
    hasNext,
    handleArchive,
    handleSelectMailbox,
    handleSelectLabel,
    handleOpenCompose,
    handleSelectMessage,
    handleDismissCompose,
    handleManualRefresh,
    handleSignOut,
    handleReorderMailboxes,
    handlePaletteOpenChange,
    handleOpenMailboxesPalette,
    handleOpenLabelsPalette,
    setIsPaletteOpen,
    clearListSearch,
    handleSearchEnter,
    handleSearchAddress,
    handleUseRecentSearch,
    handleAddSearchCondition,
    handleSearchInputChange,
    handleSearchInputKeyDown,
    handleCloseMessage,
    handleNavigatePrev,
    handleNavigateNext,
    setSelectedConversationMessageId,
    handleReply,
    handleReplyAll,
    handleForward,
    handleDeleteMessage,
    handleMoveMessage,
    handleMarkAsUnread,
    handleMarkAsRead,
    handleToggleFlagged,
    handleSetMessageLabel,
    handleSimpleLoginAction,
    handleUnsubscribe,
    handleCreateLabel,
    handleUpdateLabel,
    handleDeleteLabel,
    handleQuickReply,
    loadAttachmentHoverPreview,
    handlePreviewAttachment,
    handleDownloadAttachment,
    handleUntrash,
    handleReportSpam,
    senderListActionFor,
    handleNotSpam,
    handleBulkDelete,
    handleBulkMove,
    handleArchiveMessages,
    handleBulkMarkAsUnread,
    handleBulkMarkAsRead,
    handleMarkMailboxAsRead,
    handleBulkReportSpam,
    loadMoreMessages,
    hasMoreMessages,
    isLoadingMore,
    loadMoreFailed,
    handleSendMessage,
    handleComposeImageUpload,
    handleExpandCompose,
    closeAttachmentPreview,
    handleCreateMailbox,
    handleDeleteMailbox,
    handleRenameMailbox,
    handleEmptyMailbox,
  };
}
