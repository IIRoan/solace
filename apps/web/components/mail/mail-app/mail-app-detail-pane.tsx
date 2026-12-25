"use client";

import dynamic from "next/dynamic";
import { useLayoutEffect, useRef } from "react";
import { createLogger } from "@workspace/logger";
import { MOTION_EASING, revealSequence } from "@workspace/ui/lib/motion";
import { toast } from "@workspace/ui/lib/toast";
import { cn } from "@workspace/ui/lib/utils";
import { applyMailListViewFilter, mailErrorMessage, resolveTimezone, type TimeFormat } from "@workspace/calendar-core";
import { resolveEventColorValue } from "@workspace/ui/components/calendar";
import { Typography, TypographySize, TypographyWeight } from "@workspace/ui/solace";
import { useNextEvent } from "@/hooks/use-next-event";
import { useNow } from "@/hooks/use-now";
import { describeUpNext, formatTimeOfDay } from "@/lib/greeting";
import { MessageReader } from "@/components/mail/message-reader";
import type { MailAppContentController } from "@/components/mail/use-mail-app-content-controller";
import { MailReaderLayer, useMailReaderDrawer } from "./mail-reader-layer";

const log = createLogger("mail-app-detail-pane");

/** A line's own mask; the padding keeps descenders inside it. */
const MASK = "-mt-[0.08em] -mb-[0.16em] overflow-hidden pt-[0.08em] pb-[0.16em]";

const ComposeForm = dynamic(
  () => import("@/components/mail/compose-dialog").then((m) => m.ComposeForm),
  { ssr: false },
);

export function MailAppDetailPane({
  controller,
}: {
  controller: MailAppContentController;
}) {
  const {
    isMobile,
    isFullCompose,
    selectedMessage,
    selectedIsDraft,
    selectedMessageId,
    selectedConversationMessages,
    isSelectedConversationReady,
    isMessageBodyLoading,
    retryMessageBody,
    selectedMessageIsDecrypting,
    conversationDecryptedPreviews,
    conversationAttachments,
    setSelectedConversationMessageId,
    selectedMessagePlaintext,
    selectedMessageDecryptedHtml,
    selectedMessageDecryptedAttachments,
    selectedMessageSignatureVerificationState,
    selectedMessageSenderKeyTrustState,
    reviewSelectedSigner,
    selectedMessageDecryptError,
    selectedMessageReadState,
    activeMailbox,
    isBusy,
    handleReply,
    handleReplyAll,
    handleForward,
    handleDeleteMessage,
    handleMoveMessage,
    handleMarkAsUnread,
    handleToggleFlagged,
    handleSetMessageLabel,
    handleSimpleLoginAction,
    handleUnsubscribe,
    handleCreateLabel,
    handleUpdateLabel,
    handleDeleteLabel,
    labels,
    timeFormat,
    timezone,
    handleCloseMessage,
    handleSearchAddress,
    handleNavigatePrev,
    handleNavigateNext,
    hasPrev,
    hasNext,
    handleArchive,
    handleQuickReply,
    loadAttachmentHoverPreview,
    handlePreviewAttachment,
    handleDownloadAttachment,
    handleUntrash,
    handleReportSpam,
    senderListActionFor,
    handleNotSpam,
    accountEmail,
    accountDisplayName,
    composeMailPolicy,
    activeLabelId,
    selectedMailboxName,
  } = controller;
  // Each conversation gets its own surface; it shows at once with its header while the rest loads.
  const openKey = selectedMessage && !selectedIsDraft ? (selectedMessage.threadId ?? selectedMessage.id) : null;
  const drawer = useMailReaderDrawer(openKey, isSelectedConversationReady);

  if (!activeMailbox) {
    return null;
  }

  const sheetShown = drawer.layers.some((layer) => !layer.leaving);
  const panes = (
    <>
      <div
        className="absolute inset-0 transition-[transform,opacity] duration-200 ease-in-out motion-reduce:transition-opacity"
        style={{
          opacity: isFullCompose ? 0 : 1,
          transform: isFullCompose ? "translateX(-16px)" : "translateX(0)",
          pointerEvents: isFullCompose || isMobile ? "none" : "auto",
        }}
      >
        {/* On mobile the reader only shows once a message is picked, so it never needs the empty state. */}
        {isMobile ? (
          <div
            aria-hidden
            className={cn(
              "absolute inset-0 bg-black/60 transition-opacity duration-200",
              sheetShown ? "opacity-100" : "opacity-0",
            )}
          />
        ) : drawer.showEmpty ? (
          <MailReaderEmptyState
            name={accountDisplayName}
            unread={
              applyMailListViewFilter(activeMailbox.messages, "all", activeLabelId).filter(
                (message) => !message.keywords?.["$seen"],
              ).length
            }
            place={labels.find((label) => label.id === activeLabelId)?.name ?? selectedMailboxName}
            timezone={resolveTimezone(timezone)}
            timeFormat={timeFormat}
          />
        ) : null}
        {drawer.layers.map(({ key, slideIn, leaving }) => (
          <MailReaderLayer
            key={key}
            sheet={isMobile}
            onClose={handleCloseMessage}
            slideIn={slideIn}
            leaving={leaving}
            onEntered={() => drawer.finishEnter(key)}
            onLeft={drawer.finishLeave}
          >
            {key === openKey && selectedMessage ? (
              <MessageReader
                message={selectedMessage}
                selectedMessageId={selectedMessage?.id ?? null}
                conversationMessages={selectedConversationMessages}
                conversationPreviews={conversationDecryptedPreviews}
                conversationAttachments={conversationAttachments}
                loading={{
                  messageBody: isMessageBodyLoading,
                  decrypting: selectedMessageIsDecrypting,
                  conversation: !drawer.loaded,
                }}
                onRetryBody={retryMessageBody}
                onSelectConversationMessage={(id) =>
                  setSelectedConversationMessageId(id)
                }
                plaintext={selectedMessagePlaintext}
                decryptedHtml={selectedMessageDecryptedHtml}
                attachments={selectedMessageDecryptedAttachments ?? undefined}
                signatureVerificationState={
                  selectedMessageSignatureVerificationState
                }
                senderKeyTrustState={selectedMessageSenderKeyTrustState}
                onReviewSigner={reviewSelectedSigner}
                decryptError={selectedMessageDecryptError}
                readState={selectedMessageReadState}
                accountEncryptedAtRest={activeMailbox.accountEncryptedAtRest}
                isBusy={isBusy}
                mailboxes={activeMailbox.mailboxes}
                currentMailboxId={activeMailbox.selectedMailboxId}
                onReply={handleReply}
                onReplyAll={handleReplyAll}
                onForward={handleForward}
                onDelete={() =>
                  void handleDeleteMessage().catch((error) =>
                    log.error("Failed to delete message", error),
                  )
                }
                onMove={(targetId) =>
                  void handleMoveMessage(targetId).catch((error) =>
                    log.error("Failed to move message", error),
                  )
                }
                onMarkAsUnread={() =>
                  void handleMarkAsUnread().catch((error) =>
                    log.error("Failed to mark message as unread", error),
                  )
                }
                onToggleFlagged={() =>
                  void handleToggleFlagged(selectedMessage.id).catch((error) =>
                    log.error("Failed to toggle flagged", error),
                  )
                }
                onSetLabel={(labelId, assigned) =>
                  selectedMessage
                    ? void handleSetMessageLabel(
                        selectedMessage.id,
                        labelId,
                        assigned,
                      ).catch((error) =>
                        log.error("Failed to set message label", error),
                      )
                    : undefined
                }
                onSimpleLoginAction={(message, mode) =>
                  void handleSimpleLoginAction(message, mode).catch((error) =>
                    log.error("Failed to run SimpleLogin action", error),
                  )
                }
                onUnsubscribe={(message) =>
                  void handleUnsubscribe(message).catch((error) =>
                    log.error("Failed to unsubscribe", error),
                  )
                }
                onCreateLabel={(name, color) => handleCreateLabel(name, color)}
                onUpdateLabel={(id, updates) => handleUpdateLabel(id, updates)}
                onDeleteLabel={(id) =>
                  void handleDeleteLabel(id).catch((error: unknown) =>
                    toast.error(mailErrorMessage(error, "Could not delete the label.")),
                  )
                }
                labels={labels}
                timeFormat={timeFormat}
                timezone={timezone}
                onSearchAddress={handleSearchAddress}
                onClose={handleCloseMessage}
                onNavigatePrev={handleNavigatePrev}
                onNavigateNext={handleNavigateNext}
                navigation={{ hasPrev, hasNext }}
                onArchive={handleArchive}
                onSendReply={handleQuickReply}
                onLoadAttachmentPreview={loadAttachmentHoverPreview}
                onPreviewAttachment={handlePreviewAttachment}
                onDownloadAttachment={handleDownloadAttachment}
                onUntrash={() =>
                  void handleUntrash().catch((error) =>
                    log.error("Failed to move out of trash", error),
                  )
                }
                onReportSpam={() =>
                  void handleReportSpam().catch((error) =>
                    log.error("Failed to report spam", error),
                  )
                }
                senderListActionFor={senderListActionFor}
                onNotSpam={() =>
                  void handleNotSpam().catch((error) =>
                    log.error("Failed to move out of spam", error),
                  )
                }
                onConversationMessageDelete={(id) =>
                  void handleDeleteMessage(id).catch((error) =>
                    log.error("Failed to delete message", error),
                  )
                }
                onConversationMessageMarkUnread={(id) =>
                  void handleMarkAsUnread(id).catch((error) =>
                    log.error("Failed to mark message as unread", error),
                  )
                }
                onConversationMessageMove={(id, mailboxId) =>
                  void handleMoveMessage(mailboxId, id).catch((error) =>
                    log.error("Failed to move message", error),
                  )
                }
                accountEmail={activeMailbox?.email ?? accountEmail}
                accountName={accountDisplayName}
                identities={activeMailbox.pickerIdentities}
                mailServerLimits={composeMailPolicy.limits}
              />
            ) : undefined}
          </MailReaderLayer>
        ))}
      </div>

      <MailFullComposeLayer controller={controller} />
    </>
  );

  return (
    <div
      className={
        isMobile
          ? "pointer-events-none absolute inset-0 z-20 overflow-hidden"
          : "relative min-w-0 flex-1 overflow-hidden rounded-sheet"
      }
    >
      {panes}
    </div>
  );
}

/** Full-window compose; the form mounts only while open, so opening the mailbox never builds a hidden editor. */
function MailFullComposeLayer({
  controller,
}: {
  controller: MailAppContentController;
}) {
  const {
    isFullCompose,
    activeMailbox,
    accountEmail,
    isBusy,
    composeScheduling,
    composeSessionId,
    handleDismissCompose,
    handleSendMessage,
    handleComposeImageUpload,
  } = controller;

  return (
    <div
      className="absolute inset-0 flex flex-col overflow-hidden bg-card transition-[transform,opacity] duration-200 ease-in-out motion-reduce:transition-opacity"
      style={{
        opacity: isFullCompose ? 1 : 0,
        transform: isFullCompose ? "translateX(0)" : "translateX(16px)",
        pointerEvents: isFullCompose ? "auto" : "none",
      }}
    >
      {isFullCompose && activeMailbox ? (
        <ComposeForm
          key={composeSessionId}
          identities={activeMailbox.pickerIdentities}
          fallbackFromEmail={activeMailbox.email ?? accountEmail}
          onClose={() => handleDismissCompose()}
          onSend={handleSendMessage}
          scheduling={composeScheduling}
          onImageUpload={handleComposeImageUpload}
          activeMailbox={{
            client: activeMailbox.client,
            session: activeMailbox.session,
          }}
          isBusy={isBusy}
        />
      ) : null}
    </div>
  );
}

/** What the reader shows with nothing open: a greeting, what is unread here and, quietly, the next event. */
function MailReaderEmptyState({
  name,
  unread,
  place,
  timezone,
  timeFormat,
}: {
  name: string;
  unread: number;
  place: string;
  timezone: string;
  timeFormat: TimeFormat;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const now = useNow();
  const next = useNextEvent(now);
  // Each line slides up out of its own mask once painted, every time a message closes.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    return revealSequence(root, [
      { selector: "[data-empty-heading]", offset: { y: 44 }, duration: 760, easing: MOTION_EASING.expo },
      { selector: "[data-empty-line]", offset: { y: 24 }, duration: 620, delay: 110, stagger: 190, easing: MOTION_EASING.expo },
    ]);
  }, []);
  const firstName = name.split(" ")[0];
  const color = next ? (next.event.color ?? next.calendar?.color) : undefined;

  return (
    <div ref={rootRef} className="absolute inset-0 flex flex-col items-center justify-center rounded-sheet bg-card p-8 text-center">
      <div className={MASK}>
        <h2 data-empty-heading>
          <Typography size={TypographySize.H1} weight={TypographyWeight.BOLD}>
            Good{formatTimeOfDay(now, timezone)}
            {firstName ? `, ${firstName}` : ""}
          </Typography>
        </h2>
      </div>
      <div className={cn(MASK, "mt-2.5")}>
        <p data-empty-line>
          <Typography color="secondary" size={TypographySize.MEDIUM}>
            Nothing open
            {unread > 0 ? (
              <>
                <span aria-hidden className="mx-2 text-[var(--text-tertiary)]">·</span>
                <span className="font-medium text-foreground">{unread} unread</span>&nbsp;in {place}
              </>
            ) : null}
          </Typography>
        </p>
      </div>
      {next ? (
        <div className={cn(MASK, "mt-5")}>
          <p data-empty-line className="flex items-center gap-2">
            <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: resolveEventColorValue(color) }} />
            <Typography color="tertiary" size={TypographySize.SMALL}>
              {describeUpNext(next.event, now, timezone, timeFormat)}
            </Typography>
          </p>
        </div>
      ) : null}
    </div>
  );
}
