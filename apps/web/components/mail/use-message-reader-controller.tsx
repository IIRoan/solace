"use client";

import { limitMailDisplayContent } from "@workspace/calendar-core/mail-mime-limits";

import {
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
  useReducer,
  type ReactNode,
} from "react";
import {
  buildEventReminderMailView,
  enrichSelfMailRecipient,
  formatMailThreadDateRange,
  mailErrorMessage,
  getMailThreadParticipants,
  isCalendarAttachmentMeta,
  isDecryptedEventReminderContent,
  isEventNotFoundError,
  pickOutgoingAttachmentFiles,
  resolveMailAttachmentEncryption,
  resolveMailServerLimits,
  resolveTimezone,
  splitPlaintextQuote,
  summarizeMailRecipients,
  type MailRecipientSummary,
  type MailThreadParticipant,
  extractLinkedCalendarEventId,
  extractReminderLeadMinutes,
  getCalendarEventLinkSource,
  isSolaceEventReminderEmail,
  isUnwantedMail,
} from "@workspace/calendar-core";
import { useQuery } from "@tanstack/react-query";
import { useTheme } from "next-themes";
import { slideFadeIn } from "@workspace/ui/lib/motion";
import { toast } from "@workspace/ui/lib/toast";
import { useIsMobile, usePrefersReducedMotion } from "@workspace/ui/hooks";
import type { CalendarEvent } from "@workspace/calendar-core";
import { getAllMessageLabels } from "@workspace/calendar-core";
import { isSpamMailboxRole } from "@/lib/mail/mail-mailbox-roles";
import type { MailAttachment } from "@/lib/mail/types";
import {
  classifyMessageEncryption,
  extractMessageBodies,
} from "@/lib/mail/message-security";
import { messageHasLoadedBody } from "@workspace/calendar-core";
import { updateQuickReplyDraft, useQuickReplyDraft, type QuickReplyDraft } from "@/lib/mail/quick-reply-drafts";
import { prepareOutgoingImageFiles } from "@/lib/mail/strip-image-metadata";
import {
  resolveReaderRemoteContent,
  useMailDisplaySettings,
} from "@/lib/mail/mail-display-settings";
import type { PreparedMailReader } from "@workspace/mail-reader";
import { useMailReaderDocument } from "./message-reader/use-mail-reader-document";
import { calendarApiService } from "@/lib/calendar-api-service";
import { webQueryKeys } from "@/lib/query-keys";
import { useMailDetailsBeside } from "@/hooks/use-mail-details-beside";
import { useMailCalendarInvitation } from "@/hooks/use-mail-calendar-invitation";
import {
  initialMessageReaderChromeState,
  initialMessageReaderUiState,
  messageReaderChromeReducer,
  messageReaderUiReducer,
} from "./message-reader-ui-state";
import type { MessageReaderProps } from "./message-reader-types";
import { EMPTY_ARRAY, MOVE_EXCLUDED_ROLES } from "./message-reader/constants";

type LinkedCalendarEventState = {
  eventId: string;
  event: CalendarEvent | null;
  loading: boolean;
  deleted: boolean;
  error: string | null;
  onRetry?: () => void;
};

export type KeyedMailAttachment = { key: string; attachment: MailAttachment };

/** Message id keeps keys unique: decrypted attachments have no blob id and a thread can repeat a file. */
function keyAttachments(
  messageId: string,
  attachments: MailAttachment[],
): KeyedMailAttachment[] {
  return attachments.map((attachment, index) => ({
    key: `${messageId}:${attachment.blobId ?? index}`,
    attachment,
  }));
}

export type MessageReaderViewModel = {
  message: NonNullable<MessageReaderProps["message"]>;
  isFlagged: boolean;
  messageLabels: ReturnType<typeof getAllMessageLabels>;
  messageState: ReturnType<typeof classifyMessageEncryption>;
  displayHtml: string;
  displayText: string;
  renderAsHtml: boolean;
  senderEmail: string;
  senderName: string | undefined;
  enrichedSender: ReturnType<typeof enrichSelfMailRecipient>;
  recipients: MailRecipientSummary;
  otherMailboxes: MessageReaderProps["mailboxes"];
  orderedConversationMessages: NonNullable<
    MessageReaderProps["conversationMessages"]
  >;
  threadSubject: string;
  threadDateRange: string | null;
  threadParticipants: MailThreadParticipant[];
  threadAttachments: KeyedMailAttachment[];
  isInTrash: boolean;
  isInSpam: boolean;
  canReportSpam: boolean;
  canNotSpam: boolean;
  plaintextBody: string;
  plaintextQuote: string | null;
  prepared: PreparedMailReader;
  htmlHasQuote: boolean;
  remoteContentPrompt: ReturnType<typeof resolveReaderRemoteContent>["prompt"];
  trackers: PreparedMailReader["analysis"]["trackers"];
  shouldReplaceBodyWithEventReminder: boolean;
  isReminderEventLoading: boolean;
  eventReminderView: ReturnType<typeof buildEventReminderMailView> | null;
};

export function useMessageReaderController(props: MessageReaderProps) {
  const {
    message,
    selectedMessageId,
    conversationMessages = EMPTY_ARRAY,
    conversationAttachments,
    loading,
    plaintext,
    decryptedHtml,
    attachments,
    accountEncryptedAtRest,
    isBusy,
    mailboxes,
    currentMailboxId,
    labels = EMPTY_ARRAY,
    onReply,
    onSendReply,
    onLoadAttachmentPreview,
    timeFormat,
    timezone,
    navigation,
    onReportSpam,
    onNotSpam,
    accountEmail,
    accountName,
    mailServerLimits = resolveMailServerLimits({}),
  } = props;
  const isMessageBodyLoading = loading?.messageBody ?? false;
  const isDecrypting = loading?.decrypting ?? false;
  const isConversationLoading = loading?.conversation ?? false;
  // The shell renders from list metadata while the body loads, so only the body area changes when it arrives.
  const isBodyLoading = Boolean(
    message && ((isMessageBodyLoading && !messageHasLoadedBody(message)) || isConversationLoading),
  );
  // Replies quote the body, and only a loaded message says which of the user's addresses it reached.
  const canReply = !isBusy && !isBodyLoading && !isDecrypting && Boolean(message && messageHasLoadedBody(message));
  const hasPrev = navigation?.hasPrev;
  const hasNext = navigation?.hasNext;
  const { settings: displaySettings } = useMailDisplaySettings();
  const [allowExternalContent, setAllowExternalContent] = useState(
    () => displaySettings.externalContentPolicy === "allow",
  );
  const externalContentKey = `${message?.id ?? ""}:${displaySettings.externalContentPolicy}`;
  const [prevExternalContentKey, setPrevExternalContentKey] =
    useState(externalContentKey);
  if (prevExternalContentKey !== externalContentKey) {
    setPrevExternalContentKey(externalContentKey);
    setAllowExternalContent(displaySettings.externalContentPolicy === "allow");
  }
  const externalContentSenderEmail = message?.from?.[0]?.email ?? null;
  const blockTrackingPixels = displaySettings.blockTrackingPixels;
  // Per-message override: never written back to the saved appearance setting.
  const [flippedMessageId, setFlippedMessageId] = useState<string | null>(null);
  const flipped = Boolean(message?.id) && flippedMessageId === message?.id;
  const { resolvedTheme } = useTheme();
  const appIsDark = resolvedTheme === "dark";
  const toggleAppearance = () =>
    setFlippedMessageId(flipped ? null : (message?.id ?? null));
  const [chrome, dispatchChrome] = useReducer(
    messageReaderChromeReducer,
    initialMessageReaderChromeState,
  );
  const {
    labelPopoverOpen,
    moreActionsOpen,
    morePopoverOpen,
    isBodyExpanded,
    showRawHtmlDialog,
  } = chrome;
  const [messageUi, dispatchMessageUi] = useReducer(
    messageReaderUiReducer,
    initialMessageReaderUiState,
  );
  const {
    emojiPickerOpen,
    isSendingReply,
    attachmentHoverPreviews,
    loadingAttachmentPreviewKey,
    showQuote,
  } = messageUi;
  const { text: replyText, files: attachedFiles } = useQuickReplyDraft(message?.id);
  // A reply kept from an earlier visit is shown open again.
  const isReplyExpanded = messageUi.isReplyExpanded || replyText !== "" || attachedFiles.length > 0;
  const updateReply = (change: (draft: QuickReplyDraft) => Partial<QuickReplyDraft>) => {
    if (message) updateQuickReplyDraft(message.id, change);
  };
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const expandedWrapRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  const detailsBeside = useMailDetailsBeside() && !isMobile;
  const prefersReducedMotion = usePrefersReducedMotion();
  const calendarEventLinkSource = message
    ? getCalendarEventLinkSource(message, plaintext)
    : null;
  const linkedCalendarEventId = calendarEventLinkSource
    ? extractLinkedCalendarEventId(calendarEventLinkSource)
    : null;
  const calendarInvitation = useMailCalendarInvitation({
    message,
    attachments,
    unwanted: message ? isUnwantedMail(message, mailboxes) : false,
  });
  const {
    hasCalendarInvitationHint,
    mailCalendarInvite,
    currentCalendarInviteEvent,
    inviteDeclined,
    inviteCancelled,
    inviteResponsePending,
    cancelProcessPending,
    handleInvitationResponse,
    handleCancelRemove,
  } = calendarInvitation;
  const isEventReminderEmail = (() => {
    if (hasCalendarInvitationHint) {
      return false;
    }
    if (
      mailCalendarInvite?.method === "REQUEST" ||
      mailCalendarInvite?.method === "CANCEL"
    ) {
      return false;
    }
    return calendarEventLinkSource
      ? isSolaceEventReminderEmail(calendarEventLinkSource)
      : false;
  })();
  const {
    data: linkedEventData,
    isLoading: isLinkedEventLoading,
    isError: isLinkedEventError,
    error: linkedEventQueryError,
    refetch: refetchLinkedEvent,
  } = useQuery({
    queryKey: webQueryKeys.eventDetail(linkedCalendarEventId),
    enabled: Boolean(isEventReminderEmail && linkedCalendarEventId),
    // TanStack only runs queryFn while enabled, so linkedCalendarEventId is guaranteed set here.
    queryFn: () => calendarApiService.getEvent(linkedCalendarEventId!),
    retry: (failureCount, error) => failureCount < 1 && !isEventNotFoundError(error),
  });
  const linkedCalendarEvent = ((): LinkedCalendarEventState | null => {
    if (!isEventReminderEmail || !linkedCalendarEventId) {
      return null;
    }
    if (isLinkedEventLoading) {
      return {
        eventId: linkedCalendarEventId,
        event: null,
        loading: true,
        deleted: false,
        error: null,
      };
    }
    if (isLinkedEventError) {
      const deleted = isEventNotFoundError(linkedEventQueryError);
      return {
        eventId: linkedCalendarEventId,
        event: null,
        loading: false,
        deleted,
        error: deleted
          ? null
          : "Event details not loaded. Check your connection and try again, or open the event in Calendar.",
        onRetry: deleted ? undefined : () => refetchLinkedEvent(),
      };
    }
    return {
      eventId: linkedCalendarEventId,
      event: linkedEventData ?? null,
      loading: false,
      deleted: false,
      error: null,
    };
  })();

  useEffect(() => {
    dispatchMessageUi({ type: "reset" });
  }, [message?.id]);

  const eventReminderView = (() => {
    if (!linkedCalendarEvent?.event) {
      return null;
    }
    if (!isDecryptedEventReminderContent(linkedCalendarEvent.event)) {
      return null;
    }

    return buildEventReminderMailView({
      event: linkedCalendarEvent.event,
      minutesBefore: calendarEventLinkSource
        ? extractReminderLeadMinutes(calendarEventLinkSource)
        : null,
      timezone: timezone ?? undefined,
      timeFormat,
    });
  })();

  const shouldReplaceBodyWithEventReminder = Boolean(
    isEventReminderEmail &&
      eventReminderView &&
      linkedCalendarEvent &&
      !linkedCalendarEvent.loading &&
      !linkedCalendarEvent.error,
  );
  const isReminderEventLoading = Boolean(
    isEventReminderEmail &&
      linkedCalendarEvent &&
      (linkedCalendarEvent.loading ||
        (!shouldReplaceBodyWithEventReminder &&
          !linkedCalendarEvent.error &&
          !linkedCalendarEvent.deleted)),
  );

  // The page's event section already is the .ics file; the details sheet lists it as a file too.
  const showsCalendarSection =
    mailCalendarInvite?.method === "REQUEST" || mailCalendarInvite?.method === "CANCEL";
  const isEventFile = ({ type, name }: MailAttachment) =>
    showsCalendarSection && isCalendarAttachmentMeta(type, name) && !(detailsBeside && name?.trim());
  const showAttachment = (attachment: MailAttachment) =>
    !displaySettings.hideInlineImageAttachments || !attachment.shownInline;
  const displayAttachments: MailAttachment[] = (
    attachments ??
    message?.attachments ??
    []
  ).filter(
    (attachment) =>
      showAttachment(attachment) && !isEventFile(attachment) && !(showsCalendarSection && attachment.unlisted),
  );

  const handleLoadAttachmentHoverPreview = (
    attachment: MailAttachment,
    previewKey: string,
  ) => {
    if (
      !displaySettings.attachmentImagePreviewsEnabled ||
      !onLoadAttachmentPreview ||
      previewKey in attachmentHoverPreviews
    ) {
      return;
    }

    dispatchMessageUi({
      type: "patch",
      patch: { loadingAttachmentPreviewKey: previewKey },
    });
    void onLoadAttachmentPreview(attachment)
      .then((preview) => {
        dispatchMessageUi({
          type: "updateAttachmentHoverPreviews",
          updater: (current) => ({
            ...current,
            [previewKey]: preview,
          }),
        });
      })
      .catch(() => {
        dispatchMessageUi({
          type: "updateAttachmentHoverPreviews",
          updater: (current) => ({
            ...current,
            [previewKey]: null,
          }),
        });
      })
      .finally(() => {
        dispatchMessageUi({
          type: "clearLoadingAttachmentPreviewKeyIf",
          previewKey,
        });
      });
  };

  const handleSendReply = async () => {
    if (!canReply) return;
    if (onSendReply) {
      if (!replyText.trim()) {
        toast.error("Enter a reply message.");
        return;
      }
      dispatchMessageUi({ type: "patch", patch: { isSendingReply: true } });
      try {
        const current = await onSendReply(replyText, attachedFiles);
        if (current === false) {
          dispatchMessageUi({ type: "patch", patch: { isSendingReply: false } });
          return;
        }
        updateReply(() => ({ text: "", files: [] }));
        dispatchMessageUi({ type: "patch", patch: { isSendingReply: false } });
      } catch (error) {
        toast.error(
          mailErrorMessage(
            error,
            "Reply not sent. Check your connection and try again.",
          ),
        );
        dispatchMessageUi({ type: "patch", patch: { isSendingReply: false } });
      }
    } else {
      onReply();
      updateReply(() => ({ text: "" }));
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    void prepareOutgoingImageFiles(Array.from(e.target.files ?? []))
      .then((prepared) => {
        const accepted = pickOutgoingAttachmentFiles(prepared, {
          maxBytes: mailServerLimits.maxOutgoingAttachmentBytes,
          onReject: (error) => toast.error(error),
        });
        if (accepted.length > 0) {
          updateReply(({ files }) => ({ files: [...files, ...accepted] }));
        }
      })
      .catch(() => toast.error("Could not attach the file."));
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  useLayoutEffect(() => {
    const wrap = expandedWrapRef.current;
    const textarea = textareaRef.current;
    if (!isReplyExpanded || !wrap || !textarea) return;
    textarea.style.height = `${textarea.scrollHeight}px`;
    // A kept reply opens with its message, which keeps the focus.
    if (!messageUi.isReplyExpanded || document.activeElement === textarea) return;
    textarea.focus();
    if (prefersReducedMotion) return;
    // Fade only: tweening height would re-lay out the mail iframe every frame.
    const animation = slideFadeIn(wrap, { y: 4 }, { duration: 160 });
    return () => animation?.cancel();
  }, [message?.id, isReplyExpanded, messageUi.isReplyExpanded, prefersReducedMotion]);

  const autoResizeTextarea = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  };

  // A verified body must never borrow an unsigned HTML alternative from the mailbox preview.
  const _earlyBodies = message && props.readState !== "decrypted" ? extractMessageBodies(message) : null;
  const limitedBodies = limitMailDisplayContent({
    html: decryptedHtml ?? (_earlyBodies?.html || ""),
    text: plaintext ?? (_earlyBodies?.text || ""),
    truncated: !decryptedHtml && plaintext == null && _earlyBodies?.truncated,
  });
  const _displayHtml = limitedBodies.html ?? "";
  const _displayText = limitedBodies.text ?? "";

  const { body: plaintextBody, quote: plaintextQuote } = splitPlaintextQuote(_displayText);
  const remoteContent = (hasRemoteContent: boolean) =>
    resolveReaderRemoteContent({
      settings: displaySettings,
      hasRemoteContent,
      senderEmail: externalContentSenderEmail,
      loadedForMessage: allowExternalContent,
    });
  const { blockRemoteImages } = remoteContent(false);
  const prepared = useMailReaderDocument(
    {
      html: _displayHtml,
      appIsDark,
      emailAppearance: displaySettings.emailAppearance,
      flipped,
      blockRemoteImages,
      blockTrackingPixels,
    },
    displaySettings.confirmExternalLinks,
  );
  const { hasQuote: htmlHasQuote, trackers, renderedDark: isDark } = prepared.analysis;
  const { prompt: remoteContentPrompt } = remoteContent(prepared.analysis.hasRemoteContent);

  const earlyReturn: ReactNode | null = !message ? (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-1 p-8">
      <p className="text-sm text-muted-foreground">Select a conversation</p>
    </div>
  ) : null;

  const isFlagged = message?.keywords?.["$flagged"] === true;
  const messageLabels = message ? getAllMessageLabels(message, labels) : [];
  const viewModel = ((): MessageReaderViewModel | null => {
    if (!message) return null;

    const displayHtml = _displayHtml;
    const displayText = _displayText;
    const isHtmlEmail = Boolean(displayHtml);
    // The text version has no place for pictures, and those shown in the HTML are missing from the files.
    const hasShownPictures = attachments?.some((attachment) => attachment.shownInline) ?? false;
    const renderAsHtml = isHtmlEmail && (htmlHasQuote || hasShownPictures || !plaintextQuote);

    const senderEmail = message.from?.[0]?.email ?? "";
    const senderName = message.from?.[0]?.name ?? undefined;
    const enrichedSender = enrichSelfMailRecipient(
      { email: senderEmail, name: senderName },
      { email: accountEmail, name: accountName },
    );

    const otherMailboxes = mailboxes.filter(
      (m) =>
        m.id !== currentMailboxId &&
        !MOVE_EXCLUDED_ROLES.has(m.role?.toLowerCase() ?? ""),
    );

    const orderedConversationMessages = conversationMessages.length
      ? conversationMessages
      : [message];
    const newestMessage =
      orderedConversationMessages[orderedConversationMessages.length - 1] ??
      message;
    const isThread = orderedConversationMessages.length > 1;
    // The open message's own list is decrypted already; the others fill in as their previews decrypt.
    const threadAttachments = isThread
      ? orderedConversationMessages.flatMap((threadMessage) =>
          keyAttachments(
            threadMessage.id,
            threadMessage.id === message.id
              ? displayAttachments
              : (conversationAttachments?.[threadMessage.id] ?? []).filter(
                  (attachment) => showAttachment(attachment) && !attachment.unlisted,
                ),
          ),
        )
      : [];

    const currentMailboxRole = mailboxes
      .find((m) => m.id === currentMailboxId)
      ?.role?.toLowerCase();
    const isInTrash = currentMailboxRole === "trash";
    const isInSpam = isSpamMailboxRole(currentMailboxRole);
    const canReportSpam = Boolean(onReportSpam) && !isInSpam && !isInTrash;
    const canNotSpam = Boolean(onNotSpam) && isInSpam;

    return {
      message,
      isFlagged,
      messageLabels,
      messageState: resolveMailAttachmentEncryption(classifyMessageEncryption(message), attachments),
      displayHtml,
      displayText,
      renderAsHtml,
      senderEmail,
      senderName,
      enrichedSender,
      recipients: summarizeMailRecipients(message, {
        email: accountEmail,
        name: accountName,
        identityEmails: props.identities?.map((identity) => identity.email),
      }),
      otherMailboxes,
      orderedConversationMessages,
      threadSubject: newestMessage.subject || message.subject || "",
      threadDateRange: isThread
        ? formatMailThreadDateRange(orderedConversationMessages, timezone)
        : null,
      threadParticipants: isThread
        ? getMailThreadParticipants(orderedConversationMessages, accountEmail)
        : [],
      threadAttachments,
      isInTrash,
      isInSpam,
      canReportSpam,
      canNotSpam,
      plaintextBody,
      plaintextQuote,
      prepared,
      htmlHasQuote,
      remoteContentPrompt,
      trackers,
      shouldReplaceBodyWithEventReminder,
      isReminderEventLoading,
      eventReminderView,
    };
  })();


  return {
    earlyReturn,
    viewModel,
    message,
    isFlagged,
    messageLabels,
    isMobile,
    detailsBeside,
    isBusy,
    isDecrypting,
    isBodyLoading,
    isConversationLoading,
    canReply,
    isDark,
    appIsDark,
    toggleAppearance,
    hasPrev,
    hasNext,
    displaySettings,
    allowExternalContent,
    setAllowExternalContent,
    externalContentSenderEmail,
    blockRemoteImages,
    blockTrackingPixels,
    chrome,
    dispatchChrome,
    messageUi,
    dispatchMessageUi,
    fileInputRef,
    textareaRef,
    expandedWrapRef,
    displayAttachments,
    displayAttachmentItems: message
      ? keyAttachments(message.id, displayAttachments)
      : [],
    attachmentHoverPreviews,
    loadingAttachmentPreviewKey,
    labelPopoverOpen,
    moreActionsOpen,
    morePopoverOpen,
    isBodyExpanded,
    showRawHtmlDialog,
    replyText,
    attachedFiles,
    updateReply,
    emojiPickerOpen,
    isSendingReply,
    isReplyExpanded,
    showQuote,
    selectedMessageId,
    calendarInvitation,
    mailCalendarInvite,
    currentCalendarInviteEvent,
    inviteDeclined,
    inviteCancelled,
    inviteResponsePending,
    cancelProcessPending,
    handleInvitationResponse,
    handleCancelRemove,
    isEventReminderEmail,
    linkedCalendarEvent,
    handleLoadAttachmentHoverPreview,
    handleSendReply,
    handleFileSelect,
    autoResizeTextarea,
    props,
  };
}

export type MessageReaderController = ReturnType<
  typeof useMessageReaderController
>;
