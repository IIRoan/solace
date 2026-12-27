import { captureSessionDataScope, isSessionDataScopeCurrent } from "@workspace/native-core/lib/session-data-lifecycle";
import { useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import {
  canArchiveFromMailboxRole,
  describeMailDelete,
  isInSpam,
  listableSender,
  getMailUnsubscribePage,
  mailErrorMessage,
  resolveAttachmentPreviewKind,
  resolveMailAutoAdvanceTarget,
  resolveMarkAsReadDelayMs,
  MAIL_UNSUBSCRIBE_LABELS,
  type MailAttachmentPreviewKind,
  type SimpleLoginActionMode,
} from "@workspace/calendar-core";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { useMailCompose } from "@/providers/MailComposeProvider";
import { useMailSelection } from "@/providers/MailSelectionProvider";
import { leaveReader, mailMessageRoute } from "@/lib/mail-routes";
import { restoreToReaderOrder } from "@/lib/mail/reader-order";
import {
  releaseMarkAsReadSuppression,
  suppressMarkAsRead,
  useMailMutations,
  useMailUnsubscribeAction,
  useSimpleLoginAliasAction,
  type MailRemovalInput,
} from "@/lib/mail/use-mail";
import {
  canMoveToMailboxRole,
  getPrimaryMailboxId,
  isSpamMailboxRole,
} from "@/lib/mail/mail-helpers";
import { useMailListSettings } from "./use-mail-list-settings";
import { useMailUndoToast } from "./use-mail-undo-toast";
import { useArchiveMailbox } from "./use-archive-mailbox";
import {
  shareCachedAttachment,
  releaseCachedAttachment,
  writeAttachmentToCache,
} from "@/lib/mail/attachment-cache";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import type { JmapAttachment, JmapEmailMessage } from "@/lib/mail/types";

export type MessageSheetView = "menu" | "move" | "label" | "sender" | "html" | null;

export type MailAttachmentPreview = {
  attachment: JmapAttachment;
  kind: MailAttachmentPreviewKind;
  cacheKey: string;
};

export function useMailMessageActions({
  messageId,
  message,
  runtime,
}: {
  messageId: string;
  message: JmapEmailMessage | null;
  runtime: MailRuntime | undefined;
}) {
  const { back, canGoBack, push, replace } = useRouter();
  const { readerOrder, setReaderOrder } = useMailSelection();
  const { openCompose: presentCompose } = useMailCompose();
  const { toast } = useToast();
  const {
    markAsRead,
    markAsUnread,
    toggleFlagged,
    moveToTrash,
    deleteMessage,
    moveToMailbox,
    setMessageLabel,
  } = useMailMutations(runtime);
  const simpleLoginAction = useSimpleLoginAliasAction(runtime);
  const unsubscribeAction = useMailUnsubscribeAction(runtime);
  const { settings: listSettings, isLoaded: listSettingsLoaded } =
    useMailListSettings();
  const showMoveToast = useMailUndoToast(runtime);
  const markAsReadDelayMs = resolveMarkAsReadDelayMs(
    listSettings.markAsReadDelay,
  );
  const [downloadingBlobId, setDownloadingBlobId] = useState<string | null>(
    null,
  );
  const previewRequest = useRef<AbortController | null>(null);
  useEffect(() => () => previewRequest.current?.abort(), [messageId]);
  const [preview, setPreview] = useState<MailAttachmentPreview | null>(null);
  const [activeSheetView, setActiveSheetView] =
    useState<MessageSheetView>(null);
  // Only the leaving message is busy: the next one opens while the server still answers for this one.
  const [leavingId, setLeavingId] = useState<string | null>(null);
  const stopLeaving = (id: string) => setLeavingId((current) => (current === id ? null : current));
  // The message on screen, null once the reader is gone, so work that finishes late never moves another screen.
  const openIdRef = useRef<string | null>(null);
  useEffect(() => {
    openIdRef.current = messageId;
    return () => {
      openIdRef.current = null;
    };
  }, [messageId]);
  const markReadHandledIdRef = useRef<string | null>(null);

  const isFlagged = Boolean(message?.keywords?.["$flagged"]);
  const isSeen = Boolean(message?.keywords?.["$seen"]);
  const loadedMessageId = message?.id;
  const { mutate: markAsReadMutate } = markAsRead;

  // Mark read once per visit; a mid-visit "mark unread" also claims the id so it is not undone.
  useEffect(() => {
    if (
      !runtime ||
      !messageId ||
      loadedMessageId !== messageId ||
      isSeen ||
      !listSettingsLoaded
    )
      return;
    if (markAsReadDelayMs === null) return;
    if (markReadHandledIdRef.current === messageId) return;
    const markRead = () => {
      if (markReadHandledIdRef.current === messageId) return;
      markReadHandledIdRef.current = messageId;
      markAsReadMutate(messageId);
    };
    if (markAsReadDelayMs === 0) {
      markRead();
      return;
    }
    const timer = setTimeout(markRead, markAsReadDelayMs);
    return () => clearTimeout(timer);
  }, [
    isSeen,
    loadedMessageId,
    listSettingsLoaded,
    markAsReadDelayMs,
    markAsReadMutate,
    messageId,
    runtime,
  ]);

  useEffect(() => {
    return () => {
      releaseMarkAsReadSuppression(messageId);
    };
  }, [messageId]);

  const currentMailboxId = message
    ? (Object.keys(message.mailboxIds ?? {})[0] ?? null)
    : null;
  const currentMailbox = runtime?.mailboxes.find((mailbox) =>
    currentMailboxId ? mailbox.id === currentMailboxId : false,
  );
  const currentMailboxRole = currentMailbox?.role ?? null;
  const inboxMailboxId =
    getPrimaryMailboxId(runtime?.mailboxes ?? [], "inbox");
  const canArchive = canArchiveFromMailboxRole(currentMailboxRole);
  const resolveArchiveMailboxId = useArchiveMailbox(runtime);
  const spamMailboxId =
    runtime?.mailboxes.find((mailbox) => isSpamMailboxRole(mailbox.role))?.id ??
    null;
  const moveTargets =
    runtime && message
      ? runtime.mailboxes.filter(
          (mailbox) =>
            !Object.hasOwn(message.mailboxIds ?? {}, mailbox.id) &&
            canMoveToMailboxRole(mailbox.role),
        )
      : [];
  /** The sender the lists can hold; null for the user's own mail. */
  const senderAddress = listableSender(message?.from, [
    runtime?.session?.username,
    ...(runtime?.identities ?? []).map((identity) => identity.email),
  ]);
  const inSpam = message !== null && isInSpam(message, runtime?.mailboxes ?? []);
  const isActionBusy = markAsUnread.isPending || leavingId === messageId;

  const scope = captureSessionDataScope();

  /** Opens the next message in list order while the open one leaves, or returns to the list. */
  const leaveAfterRemoval = (removedId: string) => {
    setLeavingId(removedId);
    const next = resolveMailAutoAdvanceTarget(
      readerOrder,
      [removedId],
      removedId,
      listSettings.autoAdvance,
    );
    setReaderOrder((order) => order.filter((id) => id !== removedId));
    if (openIdRef.current !== removedId) return;
    if (next) replace(mailMessageRoute(next) as never);
    else leaveReader({ back, canGoBack, replace });
  };

  const cacheAttachment = (attachment: JmapAttachment, cacheKey: string) =>
    writeAttachmentToCache({
      attachment,
      cacheKey,
      runtime,
      scope,
    });

  // Stable per preview so the modal loads once instead of on every screen render.
  const loadPreview = async () => {
    if (!preview) throw new Error("No attachment selected.");
    const { attachment } = preview;
    if (!previewRequest.current || previewRequest.current.signal.aborted) {
      previewRequest.current = new AbortController();
    }
    return writeAttachmentToCache({
      attachment,
      cacheKey: preview.cacheKey,
      signal: previewRequest.current.signal,
      runtime,
      scope,
    });
  };

  const handleOpenAttachment = async (
    attachment: JmapAttachment,
    cacheKey: string,
  ) => {
    const kind = resolveAttachmentPreviewKind({
      name: attachment.name,
      type: attachment.type,
    });

    if (kind) {
      previewRequest.current?.abort();
      setPreview({ attachment, kind, cacheKey });
      return;
    }

    setDownloadingBlobId(cacheKey);
    try {
      const cached = await cacheAttachment(attachment, cacheKey);
      await shareCachedAttachment(cached).finally(() =>
        releaseCachedAttachment(cached),
      );
    } catch (err) {
      toast(mailErrorMessage(err, "Could not download attachment."), "error");
    }
    setDownloadingBlobId(null);
  };

  const openCompose = (mode: "reply" | "reply-all" | "forward") => {
    if (!messageId) return;
    setActiveSheetView(null);
    presentCompose({ mode, messageId });
  };

  const handleToggleStar = () => {
    if (!message) return;
    toggleFlagged.mutate(
      { messageId: message.id, flagged: !isFlagged },
      { onError: (error) => toast(mailErrorMessage(error, "Could not update the star."), "error") },
    );
    toast(isFlagged ? "Unstarred" : "Starred");
    setActiveSheetView(null);
  };

  const handleMarkUnread = () => {
    if (!message) return;
    markReadHandledIdRef.current = message.id;
    suppressMarkAsRead(message.id);
    setActiveSheetView(null);
    markAsUnread.mutate(message.id, {
      onSuccess: () => toast("Marked as unread"),
      onError: (error) =>
        toast(
          mailErrorMessage(error, "Failed to mark message as unread."),
          "error",
        ),
    });
  };

  const handleMoveToTrash = () => {
    if (!message) return;
    setActiveSheetView(null);
    if (currentMailbox?.role === "trash") {
      const trashId = currentMailbox.id;
      Alert.alert(
        "Delete forever?",
        "This message will be permanently deleted. This cannot be undone.",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Delete",
            style: "destructive",
            onPress: () => runTrashAction(message.id, trashId),
          },
        ],
      );
      return;
    }
    runTrashAction(message.id);
  };

  const removalOutcome = (
    removedId: string,
    announce: NonNullable<MailRemovalInput["onRemoved"]>,
    failureMessage: string,
  ) => ({
    messageId: removedId,
    onRemoved: (...outcome: Parameters<typeof announce>) => {
      stopLeaving(removedId);
      announce(...outcome);
    },
    // The message is back in its folder, so the toast leads back to it.
    onRemoveFailed: (error: Error) => {
      stopLeaving(removedId);
      setReaderOrder((order) => restoreToReaderOrder(order, readerOrder, removedId));
      toast(mailErrorMessage(error, failureMessage), "error", {
        action: { label: "Open", onPress: () => push(mailMessageRoute(removedId) as never) },
      });
    },
  });

  /** Deletes for good when the message is in Trash already, which `trashId` then names. */
  const runTrashAction = (targetMessageId: string, trashId?: string) => {
    if (trashId) {
      deleteMessage.mutate({
        ...removalOutcome(
          targetMessageId,
          (_snapshot, left) => toast(describeMailDelete(1 - left.length)),
          "Failed to delete the message.",
        ),
        folderId: trashId,
      });
    } else {
      moveToTrash.mutate(
        removalOutcome(
          targetMessageId,
          (snapshot) => showMoveToast("Message moved to trash", snapshot),
          "Failed to move message to trash.",
        ),
      );
    }
    leaveAfterRemoval(targetMessageId);
  };

  const runMove = (
    movedId: string,
    targetMailboxId: string,
    successMessage: string,
    failureMessage: string,
  ) => {
    moveToMailbox.mutate({
      ...removalOutcome(
        movedId,
        (snapshot) => showMoveToast(successMessage, snapshot),
        failureMessage,
      ),
      targetMailboxId,
    });
    leaveAfterRemoval(movedId);
  };

  const moveMessage = (
    targetMailboxId: string,
    successMessage: string,
    failureMessage: string,
  ) => {
    if (!message) return;
    setActiveSheetView(null);
    runMove(message.id, targetMailboxId, successMessage, failureMessage);
  };

  const handleMoveToMailbox = (targetMailboxId: string) =>
    moveMessage(
      targetMailboxId,
      "Message moved",
      "Failed to move the message.",
    );

  const handleArchive = async () => {
    if (!message) return;
    const archivedId = message.id;
    setActiveSheetView(null);
    // The first archive creates the folder, and the message stays open and busy until it exists.
    setLeavingId(archivedId);
    const archiveMailboxId = await resolveArchiveMailboxId().catch(
      (error: unknown) => {
        stopLeaving(archivedId);
        if (isSessionDataScopeCurrent(scope))
          toast(mailErrorMessage(error, "Could not create the Archive folder."), "error");
        return null;
      },
    );
    if (archiveMailboxId && isSessionDataScopeCurrent(scope)) {
      runMove(archivedId, archiveMailboxId, "Archived", "Failed to archive.");
    }
  };

  const handleRestoreToInbox = () => {
    if (!inboxMailboxId) {
      toast("No inbox mailbox is configured for this account", "info");
      return;
    }
    handleMoveToMailbox(inboxMailboxId);
  };

  const handleReportSpam = () => {
    if (!message) return;
    if (!spamMailboxId) {
      toast("No spam mailbox is configured", "info");
      return;
    }
    moveMessage(spamMailboxId, "Reported as spam", "Failed to report spam.");
  };

  const handleSetLabel = (labelId: string, assigned: boolean) => {
    if (!message) return;
    setMessageLabel.mutate(
      { messageId: message.id, labelId, assigned },
      { onError: (error) => toast(mailErrorMessage(error, "Could not update the label."), "error") },
    );
  };

  const handleSimpleLoginAction = (
    target: JmapEmailMessage,
    mode: SimpleLoginActionMode,
  ) => {
    simpleLoginAction.mutate(
      { message: target, mode },
      {
        onSuccess: (result) => {
          if (result.mode === "run") toast(result.action.doneLabel, "success");
        },
        onError: (error) =>
          toast(
            mailErrorMessage(error, "Could not reach SimpleLogin."),
            "error",
          ),
      },
    );
  };

  const handleUnsubscribe = (target: JmapEmailMessage) => {
    unsubscribeAction.mutate(target, {
      onSuccess: (outcome) => {
        if (outcome === "unsubscribed") toast(MAIL_UNSUBSCRIBE_LABELS.done, "success");
        if (outcome === "requested") toast(MAIL_UNSUBSCRIBE_LABELS.requested, "success");
      },
      onError: (error) => {
        const page = getMailUnsubscribePage(target);
        const openPage = (url: string) => () => {
          WebBrowser.openBrowserAsync(url).catch(() => undefined);
        };
        toast(
          mailErrorMessage(error, MAIL_UNSUBSCRIBE_LABELS.failed),
          "error",
          page ? { action: { label: MAIL_UNSUBSCRIBE_LABELS.openPage, onPress: openPage(page) } } : undefined,
        );
      },
    });
  };

  return {
    activeSheetView,
    setActiveSheetView,
    preview,
    closePreview: () => {
      previewRequest.current?.abort();
      setPreview(null);
    },
    loadPreview,
    downloadingBlobId,
    isFlagged,
    isSeen,
    isStarPending: toggleFlagged.isPending,
    isActionBusy,
    currentMailbox,
    currentMailboxRole,
    inboxMailboxId,
    canArchive,
    spamMailboxId,
    moveTargets,
    senderAddress,
    inSpam,
    handleOpenAttachment,
    handleReply: () => openCompose("reply"),
    handleReplyAll: () => openCompose("reply-all"),
    handleForward: () => openCompose("forward"),
    handleToggleStar,
    handleMarkUnread,
    handleMoveToTrash,
    handleMoveToMailbox,
    handleArchive,
    handleRestoreToInbox,
    handleReportSpam,
    handleSetLabel,
    handleSimpleLoginAction,
    isSimpleLoginPending: simpleLoginAction.isPending,
    handleUnsubscribe,
    isUnsubscribePending: unsubscribeAction.isPending,
  };
}

export type MailMessageActions = ReturnType<typeof useMailMessageActions>;
