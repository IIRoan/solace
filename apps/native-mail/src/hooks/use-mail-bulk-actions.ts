import { useState } from "react";
import { Alert } from "react-native";
import { describeMailDelete, mailErrorMessage } from "@workspace/calendar-core";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import type { useMailMutations } from "@/lib/mail/use-mail";
import {
  deleteForeverPrompt,
  messageCountLabel,
} from "@/lib/mail/mail-action-messages";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import type { JmapMailbox, LabelDef } from "@/lib/mail/types";
import type { useMailUndoToast } from "./use-mail-undo-toast";
import { useArchiveMailbox } from "./use-archive-mailbox";

interface MailBulkActionsParams {
  mutations: ReturnType<typeof useMailMutations>;
  runtime: MailRuntime | undefined;
  mailboxes: JmapMailbox[];
  /** The folder whose mail is selected. */
  mailboxId: string | null;
  labels: LabelDef[];
  isInTrash: boolean;
  bulkIds: string[];
  unreadSelectedIds: string[];
  readSelectedIds: string[];
  unflaggedSelectedIds: string[];
  flaggedSelectedIds: string[];
  clearSelection: () => void;
  closeSheet: () => void;
  showMoveToast: ReturnType<typeof useMailUndoToast>;
}

export function useMailBulkActions({
  mutations,
  runtime,
  mailboxes,
  mailboxId,
  labels,
  isInTrash,
  bulkIds,
  unreadSelectedIds,
  readSelectedIds,
  unflaggedSelectedIds,
  flaggedSelectedIds,
  clearSelection,
  closeSheet,
  showMoveToast,
}: MailBulkActionsParams) {
  const {
    bulkSetKeyword,
    bulkMarkAsRead,
    bulkMarkAsUnread,
    bulkMoveToTrash,
    bulkMoveToMailbox,
    bulkDestroyMessages,
  } = mutations;
  const { toast } = useToast();
  const resolveArchiveMailboxId = useArchiveMailbox(runtime);
  const [bulkActionPending, setBulkActionPending] = useState(false);

  const isActionBusy = [
    bulkActionPending,
    bulkMarkAsRead.isPending,
    bulkMarkAsUnread.isPending,
    bulkMoveToTrash.isPending,
    bulkMoveToMailbox.isPending,
    bulkDestroyMessages.isPending,
    bulkSetKeyword.isPending,
  ].some(Boolean);

  const handleBulkMarkRead = () => {
    if (unreadSelectedIds.length === 0) return;
    bulkMarkAsRead.mutate(unreadSelectedIds, {
      onSuccess: () => {
        clearSelection();
        closeSheet();
        toast(`Marked ${unreadSelectedIds.length} as read`);
      },
      onError: (error) =>
        toast(
          mailErrorMessage(error, "Failed to mark messages as read."),
          "error",
        ),
    });
  };

  const handleBulkMarkUnread = () => {
    if (readSelectedIds.length === 0) return;
    bulkMarkAsUnread.mutate(readSelectedIds, {
      onSuccess: () => {
        clearSelection();
        closeSheet();
        toast(`Marked ${readSelectedIds.length} as unread`);
      },
      onError: (error) =>
        toast(
          mailErrorMessage(error, "Failed to mark messages as unread."),
          "error",
        ),
    });
  };

  const handleBulkDeleteForever = () => {
    if (bulkIds.length === 0 || !mailboxId) return;
    closeSheet();
    const input = { messageIds: bulkIds, folderId: mailboxId };
    Alert.alert("Delete forever?", deleteForeverPrompt(bulkIds.length), [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () =>
          bulkDestroyMessages.mutate({
            ...input,
            onRemoved: (_snapshot, left) => {
              clearSelection();
              toast(describeMailDelete(input.messageIds.length - left.length));
            },
            onRemoveFailed: (error) =>
              toast(
                mailErrorMessage(error, "Failed to delete messages."),
                "error",
              ),
          }),
      },
    ]);
  };

  const handleBulkTrash = () => {
    if (bulkIds.length === 0) return;
    if (isInTrash) {
      handleBulkDeleteForever();
      return;
    }
    closeSheet();
    const count = bulkIds.length;
    bulkMoveToTrash.mutate({
      messageIds: bulkIds,
      onRemoved: (snapshot) => {
        clearSelection();
        showMoveToast(`Moved ${count} to trash`, snapshot);
      },
      onRemoveFailed: (error) =>
        toast(
          mailErrorMessage(error, "Failed to move messages to trash."),
          "error",
        ),
    });
  };

  const moveSelection = (targetMailboxId: string, successMessage: string) => {
    bulkMoveToMailbox.mutate({
      messageIds: bulkIds,
      targetMailboxId,
      onRemoved: (snapshot) => {
        clearSelection();
        closeSheet();
        showMoveToast(successMessage, snapshot);
      },
      onRemoveFailed: (error) =>
        toast(mailErrorMessage(error, "Failed to move messages."), "error"),
    });
  };

  const handleBulkMove = (targetMailboxId: string) => {
    if (bulkIds.length === 0) return;
    const targetName =
      mailboxes.find((m) => m.id === targetMailboxId)?.name ?? "mailbox";
    moveSelection(targetMailboxId, `Moved ${bulkIds.length} to ${targetName}`);
  };

  const handleBulkArchive = async () => {
    if (bulkIds.length === 0) return;
    const archiveMailboxId = await resolveArchiveMailboxId().catch(
      (error: unknown) => {
        toast(mailErrorMessage(error, "Could not create the Archive folder."), "error");
        return null;
      },
    );
    if (archiveMailboxId) {
      moveSelection(archiveMailboxId, `Archived ${messageCountLabel(bulkIds.length)}`);
    }
  };

  const runBulkFlagUpdate = async (
    ids: string[],
    flagged: boolean,
    successMessage: string,
    errorMessage: string,
  ) => {
    setBulkActionPending(true);
    closeSheet();
    try {
      await bulkSetKeyword.mutateAsync({ ids, keyword: "$flagged", enabled: flagged });
      toast(successMessage);
      clearSelection();
    } catch (error) {
      toast(mailErrorMessage(error, errorMessage), "error");
    }
    setBulkActionPending(false);
  };

  const handleBulkStar = () => {
    if (unflaggedSelectedIds.length === 0) return;
    return runBulkFlagUpdate(
      unflaggedSelectedIds,
      true,
      `Starred ${messageCountLabel(unflaggedSelectedIds.length)}`,
      "Failed to star messages.",
    );
  };

  const handleBulkUnstar = () => {
    if (flaggedSelectedIds.length === 0) return;
    return runBulkFlagUpdate(
      flaggedSelectedIds,
      false,
      `Unstarred ${messageCountLabel(flaggedSelectedIds.length)}`,
      "Failed to unstar messages.",
    );
  };

  const handleBulkApplyLabel = async (labelId: string) => {
    if (bulkIds.length === 0) return;
    const label = labels.find((l) => l.id === labelId);
    setBulkActionPending(true);
    closeSheet();
    const applyLabel = async () => {
      await bulkSetKeyword.mutateAsync({ ids: bulkIds, keyword: `label:${labelId}`, enabled: true });
      toast(
        `Applied "${label?.name ?? labelId}" to ${bulkIds.length} messages`,
      );
      clearSelection();
    };
    await applyLabel().catch((error: unknown) => {
      toast(mailErrorMessage(error, "Failed to apply label."), "error");
    });
    setBulkActionPending(false);
  };

  return {
    isActionBusy,
    handleBulkMarkRead,
    handleBulkMarkUnread,
    handleBulkTrash,
    handleBulkDeleteForever,
    handleBulkStar,
    handleBulkUnstar,
    handleBulkApplyLabel,
    handleBulkMove,
    handleBulkArchive,
  };
}
