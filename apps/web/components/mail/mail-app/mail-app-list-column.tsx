"use client";

import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent } from "react";
import { cn } from "@workspace/ui/lib/utils";
import { MOTION_EASING, moveFrom, slideFadeIn } from "@workspace/ui/lib/motion";
import { toast } from "@workspace/ui/lib/toast";
import { WorkspaceHeader } from "@workspace/ui/components/layout";
import { SquarePen } from "lucide-react";
import { filtersToChips, mailErrorMessage } from "@workspace/calendar-core";
import { createLogger } from "@workspace/logger";
import { MAIL_LIST_WIDTH_CLASS } from "./mail-reader-transition";
import { LoadError } from "@/components/load-error";
import { MessageList } from "@/components/mail/message-list";
import { MailMailboxHeader } from "@/components/mail/mail-mailbox-header";
import { MailboxMenu } from "@/components/mail/mailbox-menu";
import { MailFilterPicker } from "@/components/mail/mail-filter-picker";
import { MailSearchSuggestions } from "@/components/mail/mail-search-suggestions";
import { NextEventCard } from "@/components/workspace/next-event-card";
import { ConnectionStatusCard } from "@/components/workspace/connection-status-card";
import { SignOutPrompt, useSignOutPrompt } from "@/components/workspace/sign-out-prompt";
import { useKnownMailFiles } from "@workspace/calendar-client/use-mail-files";
import { useListsHref } from "@/hooks/use-lists";
import { applyMailListViewFilter } from "@/components/mail/mail-app-list-chrome-state";
import type { MailAppContentController } from "@/components/mail/use-mail-app-content-controller";

const log = createLogger("mail-app-list-column");
const SEARCH_COVERAGE_TOAST = "mail-search-coverage";
const SEARCH_ISSUES_TOAST = "mail-search-issues";

/** Search notes ride in toasts so the list never moves under them: coverage once per distinct note, problems once typing pauses. */
function useSearchNoticeToasts(coverageText: string | null, issues: string[], debouncing: boolean) {
  const shownCoverageRef = useRef<string | null>(null);
  useEffect(() => {
    if (!coverageText || shownCoverageRef.current === coverageText) return;
    shownCoverageRef.current = coverageText;
    toast(coverageText, { id: SEARCH_COVERAGE_TOAST });
  }, [coverageText]);

  const issuesText = debouncing ? "" : issues.join(" ");
  useEffect(() => {
    if (issuesText) toast.warning(issuesText, { id: SEARCH_ISSUES_TOAST });
    else toast.dismiss(SEARCH_ISSUES_TOAST);
  }, [issuesText]);
}

function useSearchSuggestionsOpen(searching: boolean) {
  const [open, setOpen] = useState(false);
  const handleRegionBlur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    setOpen(false);
  };
  return { shown: open && !searching, open: () => setOpen(true), close: () => setOpen(false), handleRegionBlur };
}

function MailSearchState({ loading, query, mailbox, onRetry }: { loading: boolean; query: string; mailbox: string; onRetry: (() => void) | undefined }) {
  if (onRetry) return <LoadError title="Couldn't search your mail" onRetry={onRetry} />;
  if (loading) {
    return <div className="flex flex-1 items-center justify-center p-8"><p className="text-sm text-muted-foreground">Searching…</p></div>;
  }
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-1 p-8 text-center">
      <p className="max-w-full break-words text-sm text-foreground">{query ? `No results for “${query}”` : "No messages match these filters"}</p>
      <p className="text-xs text-muted-foreground">Search covers {mailbox} only. Open another folder to search there.</p>
    </div>
  );
}

function MailAppListHeader({
  controller,
  activeMailbox,
  title,
  unreadCount,
  openSuggestions,
  closeSuggestions,
}: {
  controller: MailAppContentController;
  activeMailbox: NonNullable<MailAppContentController["activeMailbox"]>;
  title: string;
  unreadCount: number;
  openSuggestions: () => void;
  closeSuggestions: () => void;
}) {
  const {
    activeLabelId,
    handleOpenLabelsPalette,
    handleOpenMailboxesPalette,
    handleOpenScheduledPalette,
    handleReorderMailboxes,
    handleSelectLabel,
    handleSelectMailbox,
    labels,
    scheduledSendCount,
    canEmptyFolder,
    emptyFolderLabel,
    canMarkFolderRead,
    handleMarkMailboxAsRead,
    isBusy,
    isRefreshing,
    patchListChrome,
    mailListSearch,
    advancedFilters,
    filterPanelExpanded,
    listViewFilter,
    listSettings,
    isSearching,
    isSearchDebouncing,
    searchInputRef,
    clearListSearch,
    handleSearchInputChange,
    handleSearchInputKeyDown,
    handleManualRefresh,
    accountEmail,
    timezone,
  } = controller;
  const setAdvancedFilters = (filters: typeof advancedFilters) => patchListChrome({ advancedFilters: filters });

  return (
    <MailMailboxHeader
      title={title}
      unreadCount={unreadCount}
      renderMailboxMenu={(trigger) => (
        <MailboxMenu
          trigger={trigger}
          mailboxes={activeMailbox.mailboxes}
          selectedMailboxId={activeMailbox.selectedMailboxId}
          onSelectMailbox={(id) => handleSelectMailbox(id)}
          onOpenMailboxes={handleOpenMailboxesPalette}
          onReorderMailboxes={(reordered) =>
            void handleReorderMailboxes(reordered).catch((error) =>
              log.error("Failed to reorder mailboxes", error),
            )
          }
          isBusy={isBusy}
          labels={labels}
          activeLabelId={activeLabelId}
          onSelectLabel={handleSelectLabel}
          onOpenLabels={handleOpenLabelsPalette}
          scheduledCount={scheduledSendCount}
          onOpenScheduled={handleOpenScheduledPalette}
        />
      )}
      filter={{
        value: listViewFilter,
        onChange: (value) => patchListChrome({ listViewFilter: value }),
      }}
      searchInputRef={searchInputRef}
      search={{
        value: mailListSearch,
        busy: Boolean(
          (isSearching || isSearchDebouncing) && mailListSearch.trim(),
        ),
        shortcutHint: listSettings.keyboardShortcutsEnabled,
        onFocus: openSuggestions,
        onChange: (value) => {
          handleSearchInputChange(value);
          openSuggestions();
        },
        onKeyDown: handleSearchInputKeyDown,
        // Clearing ends the search: the caret stays in the field, but the suggestions its focus opens close until the next keystroke.
        onClear: () => {
          clearListSearch();
          searchInputRef.current?.focus();
          closeSuggestions();
        },
      }}
      filters={{
        count: filtersToChips(advancedFilters).length,
        open: filterPanelExpanded,
        onOpenChange: (open) => patchListChrome({ filterPanelExpanded: open }),
        picker: (
          <MailFilterPicker
            filters={advancedFilters}
            onFiltersChange={setAdvancedFilters}
            context={{ mailboxes: activeMailbox.mailboxes, labels }}
            currentMailboxId={activeMailbox.selectedMailboxId}
            accountEmail={accountEmail}
            timezone={timezone}
          />
        ),
      }}
      refresh={{
        spinning: isRefreshing,
        disabled: isRefreshing || isBusy,
        onClick: () =>
          void handleManualRefresh().catch((error) =>
            toast.error(mailErrorMessage(error, "Could not refresh mail. Check your connection and try again.")),
          ),
      }}
      emptyFolder={
        canEmptyFolder
          ? {
              label: emptyFolderLabel,
              onClick: () => patchListChrome({ emptyFolderOpen: true }),
            }
          : undefined
      }
      onMarkAllRead={
        canMarkFolderRead
          ? () =>
              void handleMarkMailboxAsRead().catch((error) =>
                log.error("Failed to mark folder as read", error),
              )
          : undefined
      }
    />
  );
}

function describeListStatus(searching: boolean, narrowed: boolean, shownCount: number): string {
  if (searching) return "Searching…";
  if (!narrowed) return "";
  return shownCount === 1 ? "1 message" : `${shownCount} messages`;
}

/** Picking a suggestion hands focus back to the field, so a keyboard user can keep typing. */
function MailAppListSearchSuggestions({ controller }: { controller: MailAppContentController }) {
  const {
    accountEmail,
    timezone,
    recentSearches,
    searchInputRef,
    handleAddSearchCondition,
    handleSearchAddress,
    handleUseRecentSearch,
  } = controller;
  const thenRefocus =
    <T,>(action: (value: T) => void) =>
    (value: T) => {
      action(value);
      searchInputRef.current?.focus();
    };
  return (
    <MailSearchSuggestions
      accountEmail={accountEmail}
      timezone={timezone}
      recentSearches={recentSearches}
      onAddCondition={thenRefocus(handleAddSearchCondition)}
      onSearchPerson={thenRefocus(handleSearchAddress)}
      onUseRecent={thenRefocus(handleUseRecentSearch)}
    />
  );
}

export function MailAppListColumn({
  controller,
}: {
  controller: MailAppContentController;
}) {
  const {
    user,
    isMobile,
    showMobileDetailPane,
    selectedMailboxName,
    handleOpenCompose,
    handleSignOut,
    setIsPaletteOpen,
    mailListSearch,
    listViewFilter,
    activeLabelId,
    searchActive,
    searchUiActive,
    searchCoverageText,
    fileSearch,
    searchIssues,
    isSearchDebouncing,
    showSearchLoadingState,
    retryFailedSearch,
    activeMailbox,
    filteredListMessages,
    listThreadRelatedMessages,
    cachedThreadMessages,
    loadThreadMessages,
    selectedMessageId,
    handleSelectMessage,
    handleDeleteMessage,
    handleMoveMessage,
    handleArchiveMessages,
    handleMarkAsUnread,
    handleMarkAsRead,
    handleBulkDelete,
    handleBulkMove,
    handleBulkMarkAsUnread,
    handleBulkMarkAsRead,
    handleToggleFlagged,
    handleReportSpam,
    senderListActionFor,
    handleNotSpam,
    handleBulkReportSpam,
    handleSetMessageLabel,
    labels,
    timeFormat,
    timezone,
    loadMoreMessages,
    hasMoreMessages,
    isLoadingMore,
    loadMoreFailed,
    listSettings,
    scheduledSendAtById,
    composeScheduling,
  } = controller;
  const listBodyRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const hasMailbox = Boolean(activeMailbox);
  const listsHref = useListsHref();
  const { requestSignOut, signOutPrompt } = useSignOutPrompt(() => {
    void handleSignOut().catch((error) => log.error("Failed to sign out", error));
  });
  const decryptedFiles = useKnownMailFiles();
  const suggestions = useSearchSuggestionsOpen(searchUiActive);
  useSearchNoticeToasts(searchCoverageText, searchIssues, isSearchDebouncing);

  // When the header grows or shrinks, as search filters open or chips appear, the list glides to its new place instead of jumping.
  useEffect(() => {
    const header = headerRef.current;
    const body = listBodyRef.current;
    if (!header || !body || typeof ResizeObserver === "undefined") return;
    let height = header.offsetHeight;
    const observer = new ResizeObserver(() => {
      const next = header.offsetHeight;
      const delta = next - height;
      height = next;
      if (delta !== 0) moveFrom(body, { y: -delta }, { duration: 240, easing: MOTION_EASING.soft });
    });
    observer.observe(header);
    return () => observer.disconnect();
  }, [isMobile, hasMailbox]);
  const listSource = `${activeMailbox?.selectedMailboxId}|${activeLabelId}|${listViewFilter}`;

  // A new mailbox, label or filter lifts its rows in once painted, so the switch reads as fresh content in a fixed frame.
  useLayoutEffect(() => {
    const body = listBodyRef.current;
    if (!body) return;
    const enter = slideFadeIn(body, { y: 6 }, { duration: 220, easing: MOTION_EASING.soft });
    return () => enter?.cancel();
  }, [listSource]);

  if (!activeMailbox) {
    return null;
  }

  const activeLabel = labels.find((label) => label.id === activeLabelId);
  const listTitle = activeLabel?.name ?? selectedMailboxName;
  const searchQuery = mailListSearch.trim();
  const unreadCount = applyMailListViewFilter(
    activeMailbox.messages,
    "all",
    activeLabelId,
  ).filter((message) => !message.keywords?.["$seen"]).length;
  const listNarrowed =
    searchActive || listViewFilter !== "all" || Boolean(activeLabelId);
  const shownCount = filteredListMessages.length;

  return (
    <div
      className={cn(
        "flex min-h-0 flex-col",
        isMobile ? "safe-area-inset-top relative w-full" : ["shrink-0", MAIL_LIST_WIDTH_CLASS],
      )}
      inert={isMobile && showMobileDetailPane}
    >
      <WorkspaceHeader
        activeApp="mail"
        user={user ?? { name: "User", email: "" }}
        onLogout={requestSignOut}
        onOpenSettings={() => setIsPaletteOpen(true)}
        listsHref={listsHref}
        primaryAction={{
          label: "Compose",
          icon: <SquarePen aria-hidden className="size-[18px]" />,
          onClick: () => handleOpenCompose(),
        }}
        className="pr-1 pl-3.5 md:h-[74px] md:pt-1 max-md:h-[60px] max-md:px-4"
      />
      <SignOutPrompt {...signOutPrompt} />
      <div className="flex min-h-0 flex-1 flex-col" onBlur={suggestions.handleRegionBlur}>
        <div ref={headerRef} className="relative z-20 max-md:px-1.5">
          <MailAppListHeader
            controller={controller}
            activeMailbox={activeMailbox}
            title={listTitle}
            unreadCount={unreadCount}
            openSuggestions={suggestions.open}
            closeSuggestions={suggestions.close}
          />
        </div>
        <p role="status" className="sr-only">
          {describeListStatus(showSearchLoadingState, listNarrowed, shownCount)}
        </p>
        <div ref={listBodyRef} className="relative flex min-h-0 flex-1 flex-col">
          {suggestions.shown ? <MailAppListSearchSuggestions controller={controller} /> : null}
          <div className="flex min-h-0 flex-1 flex-col" inert={suggestions.shown}>
            {showSearchLoadingState || (searchActive && shownCount === 0) ? (
              <MailSearchState loading={showSearchLoadingState} query={searchQuery} mailbox={listTitle} onRetry={retryFailedSearch} />
            ) : (
              <MessageList
                key={activeMailbox.selectedMailboxId ?? "mailbox-list"}
                messages={filteredListMessages}
                relatedMessages={listThreadRelatedMessages}
                selectedMessageId={selectedMessageId}
                onSelect={handleSelectMessage}
                mailboxes={activeMailbox.mailboxes}
                currentMailboxId={activeMailbox.selectedMailboxId}
                onDelete={(id) =>
                  void handleDeleteMessage(id).catch((error) =>
                    log.error("Failed to delete message", error),
                  )
                }
                onMove={(id, targetId) =>
                  void handleMoveMessage(targetId, id).catch((error) =>
                    log.error("Failed to move message", error),
                  )
                }
                onArchive={(ids) =>
                  void handleArchiveMessages(ids).catch((error) =>
                    log.error("Failed to archive messages", error),
                  )
                }
                onMarkAsUnread={(id) =>
                  void handleMarkAsUnread(id).catch((error) =>
                    log.error("Failed to mark message as unread", error),
                  )
                }
                onMarkAsRead={(id) =>
                  void handleMarkAsRead(id).catch((error) =>
                    log.error("Failed to mark message as read", error),
                  )
                }
                onBulkDelete={(ids) =>
                  void handleBulkDelete(ids).catch((error) =>
                    log.error("Failed to delete messages", error),
                  )
                }
                onBulkMove={(ids, targetId) =>
                  void handleBulkMove(ids, targetId).catch((error) =>
                    log.error("Failed to move messages", error),
                  )
                }
                onBulkMarkAsUnread={(ids) =>
                  void handleBulkMarkAsUnread(ids).catch((error) =>
                    log.error("Failed to mark messages as unread", error),
                  )
                }
                onBulkMarkAsRead={(ids) =>
                  void handleBulkMarkAsRead(ids).catch((error) =>
                    log.error("Failed to mark messages as read", error),
                  )
                }
                onToggleFlagged={(id) =>
                  void handleToggleFlagged(id).catch((error) =>
                    log.error("Failed to toggle flagged", error),
                  )
                }
                onReportSpam={(id) =>
                  void handleReportSpam(id).catch((error) =>
                    log.error("Failed to report spam", error),
                  )
                }
                senderListActionFor={senderListActionFor}
                onNotSpam={(id) =>
                  void handleNotSpam(id).catch((error) =>
                    log.error("Failed to move out of spam", error),
                  )
                }
                onBulkReportSpam={(ids) =>
                  void handleBulkReportSpam(ids).catch((error) =>
                    log.error("Failed to report messages as spam", error),
                  )
                }
                onSetLabel={(messageId, labelId, assigned) =>
                  void handleSetMessageLabel(messageId, labelId, assigned).catch(
                    (error) => log.error("Failed to set message label", error),
                  )
                }
                labels={labels}
                timeFormat={timeFormat}
                timezone={timezone}
                weekStartsOn={composeScheduling.weekStartsOn}
                scheduledSendAtById={scheduledSendAtById}
                decryptedFiles={decryptedFiles}
                onLoadMore={
                  searchActive
                    ? undefined
                    : () =>
                        void loadMoreMessages().catch((error) =>
                          log.error("Failed to load more messages", error),
                        )
                }
                hasMore={searchActive ? false : hasMoreMessages}
                isLoadingMore={isLoadingMore}
                loadMoreFailed={loadMoreFailed}
                fileSearch={fileSearch}
                showLabelChips={listSettings.showLabelChipsInList}
                threadExpandEnabled={listSettings.threadExpandInList}
                preserveMessageOrder={searchActive}
                cachedThreadMessages={cachedThreadMessages}
                onExpandThread={loadThreadMessages}
              />
            )}
          </div>
        </div>
      </div>
      <ConnectionStatusCard mailClient={activeMailbox.client} className="mt-2 max-md:mx-3.5" />
      <NextEventCard className="mt-2 max-md:mx-3.5 max-md:mb-[max(12px,env(safe-area-inset-bottom))] max-md:bg-muted" />
    </div>
  );
}
