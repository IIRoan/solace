import { useEffect, useState } from "react";
import { Alert } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { canArchiveFromMailboxRole, mailErrorMessage } from "@workspace/calendar-core";
import type { ReachabilityProbes } from "@workspace/calendar-client/use-connection-status";
import { API_REACHABILITY_PROBES } from "@workspace/native-core/components/ConnectionStatusCard";
import { useCommandPalette } from "@workspace/native-core/providers/CommandPaletteProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { useUserTimezone } from "@workspace/native-core/hooks/use-user-timezone";
import { useUserTimeFormat } from "@workspace/native-core/hooks/use-user-time-format";
import { useUserWeekStartDay } from "@workspace/native-core/hooks/use-user-week-start-day";
import { sheetCompactBottomPadding } from "@workspace/native-core/components/sheet/sheet-padding";
import { useMailCompose } from "@/providers/MailComposeProvider";
import { useMailSelection } from "@/providers/MailSelectionProvider";
import { useMailMutations } from "@/lib/mail/use-mail";
import { useLabels } from "@/lib/mail/use-labels";
import { mailDayHeadings } from "@/lib/mail/list-day-headings";
import {
  canMoveToMailboxRole,
  getMailboxDisplayName,
  getPrimaryMailboxId,
  isSpamMailboxRole,
  sortMailboxes,
} from "@/lib/mail/mail-helpers";
import { emptyMailboxResultMessage } from "@/lib/mail/mail-action-messages";
import { filterVisibleMailboxes } from "@/lib/mail/mailbox-management";
import { mailBottomBarTotalHeight } from "@/components/mail/mail-bottom-action-bar-layout";
import { useHiddenMailboxIds } from "./use-hidden-mailbox-ids";
import { useMailAccountState } from "./use-mail-account-state";
import { useMailBulkActions } from "./use-mail-bulk-actions";
import { useMailListSearch } from "./use-mail-list-search";
import { useMailListSelection } from "./use-mail-list-selection";
import { useMailListSettings } from "./use-mail-list-settings";
import { useScheduledMailSends } from "./use-scheduled-mail-sends";
import { useMailRowHandlers } from "./use-mail-row-handlers";
import { useMailSwipeMove } from "./use-mail-swipe-move";
import { useMailUndoToast } from "./use-mail-undo-toast";
import { useZonedDayKey, zonedDayKeyInstant } from "./use-zoned-day-key";
import { useMailboxThreadRows } from "./use-mailbox-thread-rows";
import type { JmapIdentity, JmapMailbox } from "@/lib/mail/types";

type ListSheetView = "bulkMore" | "bulkMove" | "bulkLabel" | "swipeMove" | null;

const SENDER_AS_RECIPIENT_ROLES = new Set(["sent", "drafts"]);
const NO_IDENTITIES: JmapIdentity[] = [];
const NO_MAILBOXES: JmapMailbox[] = [];

export type MailListController = ReturnType<typeof useMailListController>;

export function useMailListController() {
  const { open: openCommandPalette } = useCommandPalette();
  const { openCompose } = useMailCompose();
  const { toast } = useToast();
  const insets = useSafeAreaInsets();
  const timezone = useUserTimezone();
  const timeFormat = useUserTimeFormat();
  const weekStartDay = useUserWeekStartDay();
  const { hiddenIds } = useHiddenMailboxIds();
  const { settings: listSettings } = useMailListSettings();

  const scheduledSends = useScheduledMailSends().sends;
  const scheduledSendAtById = new Map(scheduledSends.map((send) => [send.emailId, send.sendAt]));
  const account = useMailAccountState();
  const { runtime, provisioned } = account;
  const { selectedMailboxId, setSelectedMailboxId } = useMailSelection();

  const resolvedMailboxId =
    selectedMailboxId ||
    (runtime
      ? (getPrimaryMailboxId(runtime.mailboxes, "inbox") ??
        runtime.mailboxes[0]?.id ??
        null)
      : null);

  useEffect(() => {
    if (!resolvedMailboxId || selectedMailboxId) {
      return;
    }
    setSelectedMailboxId(resolvedMailboxId);
  }, [resolvedMailboxId, selectedMailboxId, setSelectedMailboxId]);

  const search = useMailListSearch({
    runtime,
    mailboxId: resolvedMailboxId,
    timezone,
  });

  const dayKey = useZonedDayKey(timezone);
  const list = useMailboxThreadRows({
    dayKey,
    runtime,
    mailboxId: resolvedMailboxId,
    searchActive: search.fieldSearchActive,
    searchRevision: search.searchRevision,
    searchMessages: search.searchMessages,
    searchQuery: search.fieldSearchQuery,
    listFilters: search.listFilters,
    listFilterActive: search.listFilterActive,
    timezone,
    refetchRuntime: account.refetchRuntime,
  });

  const selection = useMailListSelection({
    mailboxMessages: list.mailboxMessages,
    searchMessages: search.searchMessages,
    conversationExtras: list.conversationExtras,
    threadRows: list.threadRows,
    primaryMessageIds: list.primaryMessageIds,
  });

  const mutations = useMailMutations(runtime);
  const showMoveToast = useMailUndoToast(runtime);
  const { labels } = useLabels({ runtime, enabled: provisioned });

  const [activeSheetView, setActiveSheetView] = useState<ListSheetView>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const closeSheet = () => setActiveSheetView(null);

  const mailboxes = runtime?.mailboxes ?? NO_MAILBOXES;
  const selectedMailbox = mailboxes.find((m) => m.id === resolvedMailboxId);
  const trashMailboxId = getPrimaryMailboxId(mailboxes, "trash");
  const isInTrash = resolvedMailboxId === trashMailboxId;

  const bulk = useMailBulkActions({
    mutations,
    runtime,
    mailboxes,
    mailboxId: resolvedMailboxId,
    labels,
    isInTrash,
    bulkIds: selection.bulkIds,
    unreadSelectedIds: selection.unreadSelectedIds,
    readSelectedIds: selection.readSelectedIds,
    unflaggedSelectedIds: selection.unflaggedSelectedIds,
    flaggedSelectedIds: selection.flaggedSelectedIds,
    clearSelection: selection.clearSelection,
    closeSheet,
    showMoveToast,
  });

  const swipeMove = useMailSwipeMove({
    mutations,
    mailboxes,
    bulk,
    bulkIds: selection.bulkIds,
    activeSheetView,
    openSwipeMoveSheet: () => setActiveSheetView("swipeMove"),
    closeSheet,
    showMoveToast,
  });

  const rowHandlers = useMailRowHandlers({
    mutations,
    runtime,
    mailboxId: resolvedMailboxId,
    isInTrash,
    orderedMessageIds: list.threadRows.map((row) => row.latestMessage.id),
    onToggleSelect: selection.handleToggleSelect,
    onMove: swipeMove.startSwipeMove,
    showMoveToast,
  });

  const { clearSelection } = selection;
  const handleSelectMailbox = (mailboxId: string) => {
    clearSelection();
    setSelectedMailboxId(mailboxId);
  };

  const { emptyMailbox } = mutations;
  const [emptyingMailboxId, setEmptyingMailboxId] = useState<string | null>(
    null,
  );
  const handleEmptyMailbox = (mailbox: JmapMailbox) => {
    const name = getMailboxDisplayName(mailbox);
    Alert.alert(
      `Empty ${name}?`,
      `Every message in ${name} will be permanently deleted. This cannot be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Empty",
          style: "destructive",
          onPress: () => {
            setEmptyingMailboxId(mailbox.id);
            emptyMailbox.mutate(mailbox.id, {
              onSuccess: (count) => toast(emptyMailboxResultMessage(count)),
              onError: (error) =>
                toast(
                  mailErrorMessage(error, `Failed to empty ${name}.`),
                  "error",
                ),
              onSettled: () => setEmptyingMailboxId(null),
            });
          },
        },
      ],
    );
  };

  const { markMailboxAsRead } = mutations;
  const handleMarkMailboxAsRead = () => {
    if (!selectedMailbox) return;
    const name = getMailboxDisplayName(selectedMailbox);
    markMailboxAsRead.mutate(selectedMailbox.id, {
      onError: (error) =>
        toast(mailErrorMessage(error, `Could not mark ${name} as read.`), "error"),
    });
  };

  const drawerMailboxes = filterVisibleMailboxes(sortMailboxes(mailboxes), hiddenIds);

  const bulkMoveTargets = mailboxes.filter(
    (mailbox) =>
      mailbox.id !== resolvedMailboxId &&
      canMoveToMailboxRole(mailbox.role),
  );

  const bulkSheetSnapPoints = bulkSheetSnapPointsFor(activeSheetView, bulkMoveTargets.length);

  const dayHeadings = mailDayHeadings(
    list.threadRows,
    zonedDayKeyInstant(dayKey, timezone),
    timezone,
    weekStartDay,
  );

  const listExtraData = {
    mailboxId: resolvedMailboxId,
    selectionActive: selection.selectionActive,
    selectedKey: Array.from(selection.selectedIds).sort().join(","),
    previewKey: Object.keys(list.decryptedPreviews).sort().join(","),
    knownFiles: list.knownFiles,
    listSettings,
    scheduledKey: scheduledSends.map((send) => send.emailId).join(","),
  };

  return {
    // Header toolbar
    selectionActive: selection.selectionActive,
    selectedCount: selection.selectedIds.size,
    selectableCount: selection.selectableIds.length,
    mailboxName: selectedMailbox
      ? getMailboxDisplayName(selectedMailbox)
      : "Mail",
    unreadThreadCount: list.unreadThreadCount,
    listFilterActive: search.listFilterActive,
    searchCoverageText: search.searchCoverageText,
    openCommandPalette,
    openCompose,
    clearSelection: selection.clearSelection,
    handleSelectAll: selection.handleSelectAll,
    setDrawerOpen,
    setFilterOpen,
    setAccountOpen,
    connectionProbes: {
      api: API_REACHABILITY_PROBES.api,
      mail: runtime ? () => runtime.client.probeReachability() : undefined,
    } satisfies ReachabilityProbes,

    // Account / setup / runtime states
    ...account.gate,

    // Thread list
    threadRows: list.threadRows,
    dayHeadings,
    listExtraData,
    resolvedMailboxId,
    pullRefreshing: list.pullRefreshing,
    handlePullRefresh: list.handlePullRefresh,
    onEndReached: list.onEndReached,
    viewabilityConfigCallbackPairs: list.viewabilityConfigCallbackPairs,
    fetchingNextPage: list.fetchingNextPage,
    fileSearch: list.fileSearch,
    hasOlderMail: list.hasOlderMail,
    listPending: list.listPending,
    searchPending: search.searchPending,
    searchActive: search.fieldSearchActive,
    listFailed: list.listFailed,
    retryList: list.retryList,
    rowHandlers,
    decryptedPreviews: list.decryptedPreviews,
    knownFiles: list.knownFiles,
    showRecipient: selectedMailbox?.role
      ? SENDER_AS_RECIPIENT_ROLES.has(selectedMailbox.role)
      : false,
    labels,
    identities: runtime?.identities ?? NO_IDENTITIES,
    timeFormat,
    timezone,
    scheduledSendAtById,
    listSettings,
    primaryMessageIds: list.primaryMessageIds,
    selectedIds: selection.selectedIds,

    // Bulk selection + actions
    insetsBottom: insets.bottom,
    showMailChrome: provisioned && Boolean(runtime),
    listBottomPadding: mailBottomBarTotalHeight(insets.bottom),
    isInTrash,
    isInSpam: isSpamMailboxRole(selectedMailbox?.role),
    canArchive: canArchiveFromMailboxRole(selectedMailbox?.role),
    activeSheetView,
    setActiveSheetView,
    bulkSheetSnapPoints,
    bulkIds: selection.bulkIds,
    unreadSelectedIds: selection.unreadSelectedIds,
    readSelectedIds: selection.readSelectedIds,
    unflaggedSelectedIds: selection.unflaggedSelectedIds,
    flaggedSelectedIds: selection.flaggedSelectedIds,
    bulkMoveTargets,
    sheetPadCompact: sheetCompactBottomPadding(insets.bottom),
    ...bulk,
    moveSheetOpen: swipeMove.moveSheetOpen,
    moveSheetDisabled: swipeMove.moveSheetDisabled,
    handleMoveSheetSelect: swipeMove.handleMoveSheetSelect,

    // Drawer / filter / account sheets
    drawerOpen,
    drawerLoading: account.runtimeLoading,
    drawerMailboxes,
    handleSelectMailbox,
    handleEmptyMailbox,
    emptyingMailboxId,
    markReadMailbox:
      selectedMailbox && list.unreadThreadCount > 0 ? selectedMailbox : null,
    handleMarkMailboxAsRead,
    markingMailboxRead: markMailboxAsRead.isPending,
    filterOpen,
    listFilters: search.listFilters,
    handleListFiltersChange: search.handleListFiltersChange,
    fieldSearchFields: search.fieldSearchFields,
    handleSearchFieldsChange: search.handleSearchFieldsChange,
    accountOpen,
  };
}

// The move sheet grows with the folder count; the other panels have a fixed height.
function bulkSheetSnapPointsFor(view: ListSheetView, moveTargetCount: number) {
  if (view !== "bulkMove" && view !== "swipeMove") {
    return view === "bulkLabel" ? [0.55] : [0.4];
  }
  const fraction = 0.2 + Math.min(Math.max(moveTargetCount, 1), 7) * 0.05;
  return [Math.min(0.55, Math.max(0.36, fraction))];
}
