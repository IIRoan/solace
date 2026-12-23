import { useEffect, useRef } from "react";
import { useRouter } from "expo-router";
import { canArchiveFromMailboxRole } from "@workspace/calendar-core";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { mailErrorMessage } from "@/lib/mail/mail-error-message";
import { isDraftMessage } from "@/lib/mail/mail-helpers";
import { mailMessageRoute } from "@/lib/mail-routes";
import type { useMailMutations } from "@/lib/mail/use-mail";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import type { JmapEmailMessage } from "@/lib/mail/types";
import type { MailThreadRowHandlers } from "@/components/mail/MailThreadListRow";
import { useMailCompose } from "@/providers/MailComposeProvider";
import { useMailSelection } from "@/providers/MailSelectionProvider";
import type { useMailUndoToast } from "./use-mail-undo-toast";
import { useArchiveMailbox } from "./use-archive-mailbox";

interface MailRowHandlersParams {
  mutations: ReturnType<typeof useMailMutations>;
  runtime: MailRuntime | undefined;
  mailboxId: string | null;
  isInTrash: boolean;
  orderedMessageIds: string[];
  onToggleSelect: (message: JmapEmailMessage, selectableIds: string[]) => void;
  onMove: (ids: string[]) => void;
  showMoveToast: ReturnType<typeof useMailUndoToast>;
}

export function useMailRowHandlers({
  mutations,
  runtime,
  mailboxId,
  isInTrash,
  orderedMessageIds,
  onToggleSelect,
  onMove,
  showMoveToast,
}: MailRowHandlersParams): MailThreadRowHandlers {
  const router = useRouter();
  const { openCompose } = useMailCompose();
  const { setReaderOrder } = useMailSelection();
  const { toast } = useToast();
  const resolveArchiveMailboxId = useArchiveMailbox(runtime);
  // Read at tap time so the handlers keep their identity and memoized rows don't re-render.
  const orderedMessageIdsRef = useRef(orderedMessageIds);
  useEffect(() => {
    orderedMessageIdsRef.current = orderedMessageIds;
  }, [orderedMessageIds]);

  // `mutate` is stable while the mutation result object is not; rows stay memoized across swipes.
  const markReadMutate = mutations.bulkMarkAsRead.mutate;
  const markUnreadMutate = mutations.bulkMarkAsUnread.mutate;
  const moveToTrashMutate = mutations.bulkMoveToTrash.mutate;
  const moveToMailboxMutate = mutations.bulkMoveToMailbox.mutate;
  const toggleFlaggedMutate = mutations.toggleFlagged.mutate;

  const handleOpenMessage = (message: JmapEmailMessage) => {
    const mailboxes = runtime?.mailboxes ?? [];
    if (isDraftMessage(message, mailboxId, mailboxes)) {
      openCompose({ mode: "draft", messageId: message.id });
      return;
    }
    setReaderOrder(orderedMessageIdsRef.current);
    router.push(mailMessageRoute(message.id) as never);
  };

  const handleSwipeToggleRead = (ids: string[], read: boolean) => {
    if (ids.length === 0) return;
    const mutate = read ? markUnreadMutate : markReadMutate;
    mutate(ids, {
      onError: (error) =>
        toast(mailErrorMessage(error, "Failed to update message."), "error"),
    });
  };

  const handleSwipeTrash = (ids: string[]) => {
    if (ids.length === 0) return;
    return new Promise<void>((resolve) => {
      moveToTrashMutate(ids, {
        onSuccess: (_data, _ids, snapshot) =>
          showMoveToast("Moved to trash", snapshot),
        onError: (error) =>
          toast(
            mailErrorMessage(error, "Failed to move message to trash."),
            "error",
          ),
        onSettled: () => resolve(),
      });
    });
  };

  const handleSwipeArchive = async (ids: string[]) => {
    if (ids.length === 0) return;
    const targetMailboxId = await resolveArchiveMailboxId().catch(
      (error: unknown) => {
        toast(mailErrorMessage(error, "Could not create the Archive folder."), "error");
        return null;
      },
    );
    if (!targetMailboxId) return;
    await new Promise<void>((resolve) => {
      moveToMailboxMutate(
        { messageIds: ids, targetMailboxId },
        {
          onSuccess: (_data, _input, snapshot) =>
            showMoveToast("Archived", snapshot),
          onError: (error) =>
            toast(mailErrorMessage(error, "Failed to archive."), "error"),
          onSettled: () => resolve(),
        },
      );
    });
  };

  const handleSwipeToggleStar = (messageId: string, flagged: boolean) => {
    toggleFlaggedMutate(
      { messageId, flagged: !flagged },
      {
        onError: (error) =>
          toast(mailErrorMessage(error, "Failed to update message."), "error"),
      },
    );
  };

  const canArchive = canArchiveFromMailboxRole(
    runtime?.mailboxes.find((m) => m.id === mailboxId)?.role,
  );

  return ({
    onOpen: handleOpenMessage,
    onToggleSelect,
    onToggleRead: handleSwipeToggleRead,
    onTrash: isInTrash ? undefined : handleSwipeTrash,
    onArchive: canArchive ? handleSwipeArchive : undefined,
    onToggleStar: handleSwipeToggleStar,
    onMove,
  });
}
