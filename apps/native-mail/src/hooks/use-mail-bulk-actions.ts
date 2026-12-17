import { useState } from "react";
import { Alert } from "react-native";
import { getErrorMessage } from "@workspace/calendar-core";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import type { useMailMutations } from "../lib/mail/use-mail";
import {
  deleteForeverPrompt,
  messageCountLabel,
} from "../lib/mail/mail-action-messages";
import type { MailRuntime } from "../lib/mail/mail-runtime";
import type { JmapMailbox, LabelDef } from "../lib/mail/types";
import type { useMailUndoToast } from "./use-mail-undo-toast";
import { useArchiveMailbox } from "./use-archive-mailbox";

interface MailBulkActionsParams {
  mutations: ReturnType<typeof useMailMutations>;
  runtime: MailRuntime | undefined;
  mailboxes: JmapMailbox[];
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
    toggleFlagged,
    setMessageLabel,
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
    toggleFlagged.isPending,
    setMessageLabel.isPending,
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
          getErrorMessage(error, "Failed to mark messages as read."),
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
          getErrorMessage(error, "Failed to mark messages as unread."),
          "error",
        ),
    });
  };

  const handleBulkDeleteForever = () => {
    if (bulkIds.length === 0) return;
    closeSheet();
    const ids = bulkIds;
    Alert.alert("Delete forever?", deleteForeverPrompt(ids.length), [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () =>
          bulkDestroyMessages.mutate(ids, {
            onSuccess: () => {
              clearSelection();
              toast(`Permanently deleted ${messageCountLabel(ids.length)}`);
            },
            onError: (error) =>
              toast(
                getErrorMessage(error, "Failed to delete messages."),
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
    bulkMoveToTrash.mutate(bulkIds, {
      onSuccess: (_data, _ids, snapshot) => {
        clearSelection();
        showMoveToast(`Moved ${count} to trash`, snapshot);
      },
      onError: (error) =>
        toast(
          getErrorMessage(error, "Failed to move messages to trash."),
          "error",
        ),
    });
  };

  const moveSelection = (targetMailboxId: string, successMessage: string) => {
    bulkMoveToMailbox.mutate(
      { messageIds: bulkIds, targetMailboxId },
      {
        onSuccess: (_data, _input, snapshot) => {
          clearSelection();
          closeSheet();
          showMoveToast(successMessage, snapshot);
        },
        onError: (error) =>
          toast(getErrorMessage(error, "Failed to move messages."), "error"),
      },
    );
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
        toast(getErrorMessage(error, "Could not create the Archive folder."), "error");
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
      await Promise.all(
        ids.map((id) =>
          toggleFlagged.mutateAsync({ messageId: id, flagged }),
        ),
      );
      toast(successMessage);
      clearSelection();
    } catch (error) {
      toast(getErrorMessage(error, errorMessage), "error");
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
      await Promise.all(
        bulkIds.map((id) =>
          setMessageLabel.mutateAsync({
            messageId: id,
            labelId,
            assigned: true,
          }),
        ),
      );
      toast(
        `Applied "${label?.name ?? labelId}" to ${bulkIds.length} messages`,
      );
      clearSelection();
    };
    await applyLabel().catch((error: unknown) => {
      toast(getErrorMessage(error, "Failed to apply label."), "error");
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
