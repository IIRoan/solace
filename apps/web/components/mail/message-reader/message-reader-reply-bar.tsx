"use client";

import { Paperclip, Reply, X } from "lucide-react";
import { getSenderNotice } from "@workspace/calendar-core";
import { createLogger } from "@workspace/logger";
import {
  DropdownPanel,
  Icon,
  Type,
} from "@workspace/ui/solace";
import type {
  MessageReaderController,
  MessageReaderViewModel,
} from "@/components/mail/use-message-reader-controller";
import { useMailComposeSettings } from "@/lib/mail/compose-settings";
import { resolveQuickReply } from "@/lib/mail/quick-reply";
import { cn } from "@workspace/ui/lib/utils";
import { COMMON_EMOJI, READER_BLOCK_CLASS, READER_COLUMN_CLASS } from "./constants";
import { ReaderActionButton, ReaderActionIcon } from "./message-reader-action-button";
import { MessageReaderMoveMenu } from "./message-reader-move-menu";

const log = createLogger("message-reader-reply-bar");

export function MessageReaderReplyBar({
  controller,
  view,
}: {
  controller: MessageReaderController;
  view: MessageReaderViewModel;
}) {
  const {
    fileInputRef,
    textareaRef,
    expandedWrapRef,
    dispatchMessageUi,
    isReplyExpanded,
    replyText,
    attachedFiles,
    emojiPickerOpen,
    isSendingReply,
    handleFileSelect,
    handleSendReply,
    autoResizeTextarea,
    isBusy,
    canReply,
    props: { onSendReply, accountEmail, identities = [] },
  } = controller;
  const { autoSelectReplyIdentity } = useMailComposeSettings().settings;
  const {
    sender,
    to: recipients,
    toName: replyTo,
    seenAs: replyingAs,
  } = resolveQuickReply(view.message, { identities, accountEmail, autoSelectReplyIdentity });
  const senderNotice = getSenderNotice({ identities, fromEmail: sender?.email, recipients, message: view.message });

  return (
    <div className={cn(READER_COLUMN_CLASS, "shrink-0 pt-3 pb-6 max-md:pb-[max(16px,env(safe-area-inset-bottom))]")}>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleFileSelect}
        tabIndex={-1}
        aria-hidden="true"
      />

      {isReplyExpanded && replyTo ? (
        <div
          ref={expandedWrapRef}
          data-field
          className={cn(READER_BLOCK_CLASS, "flex flex-col px-5 pt-4 pb-3")}
          onBlur={(e) => {
            // Emoji picker is portalled outside this container.
            if (emojiPickerOpen) return;
            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
              if (!replyText && attachedFiles.length === 0) {
                dispatchMessageUi({
                  type: "patch",
                  patch: { isReplyExpanded: false },
                });
              }
            }
          }}
        >
          <div className="flex min-w-0 items-center gap-1.5 pb-1">
            <Reply aria-hidden className="size-4 shrink-0 text-[var(--icon-secondary)]" />
            <span className="min-w-0 truncate text-[13.5px] text-[var(--text-secondary)]">
              Reply to{" "}
              <span className="font-medium text-[var(--text-primary)]">
                {replyTo}
              </span>
              {replyingAs ? (
                <>
                  {" "}as{" "}
                  <span className="font-medium text-[var(--text-primary)]">
                    {replyingAs}
                  </span>
                </>
              ) : null}
            </span>
          </div>
          {senderNotice ? (
            <p id="reply-sender-notice" className="pb-1 text-[13px] leading-snug text-[var(--text-secondary)] [overflow-wrap:anywhere]">
              {senderNotice}
            </p>
          ) : null}
          <textarea
            ref={textareaRef}
            value={replyText}
            onChange={(e) => {
              dispatchMessageUi({
                type: "patch",
                patch: { replyText: e.target.value },
              });
              autoResizeTextarea();
            }}
            onFocus={() =>
              dispatchMessageUi({ type: "patch", patch: { isReplyExpanded: true } })
            }
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void handleSendReply().catch((error) =>
                  log.error("Failed to send reply", error),
                );
              }
            }}
            placeholder="Write your reply…"
            rows={3}
            style={{ minHeight: "4.5rem" }}
            className="w-full resize-none appearance-none border-0 bg-transparent py-1 text-[15.5px] max-md:text-base text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
            aria-label={`Reply to ${replyTo}${replyingAs ? ` as ${replyingAs}` : ""}`}
            aria-describedby={senderNotice ? "reply-sender-notice" : undefined}
            disabled={isBusy || isSendingReply}
          />
          {attachedFiles.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pb-1.5">
              {attachedFiles.map((file) => (
                <span
                  key={`${file.name}-${file.size}-${file.lastModified}`}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-foreground/[0.06] px-2.5 py-1 text-[13px] text-[var(--text-secondary)]"
                >
                  <Paperclip className="size-3 shrink-0" />
                  <span className="max-w-[120px] truncate">{file.name}</span>
                  <button
                    type="button"
                    onClick={() =>
                      dispatchMessageUi({
                        type: "patch",
                        patch: {
                          attachedFiles: attachedFiles.filter(
                            (attachment) => attachment !== file,
                          ),
                        },
                      })
                    }
                    className="ml-0.5 rounded-sm hover:text-foreground transition-colors"
                    aria-label={`Remove ${file.name}`}
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="flex items-center gap-1.5 pt-1">
            <DropdownPanel
              open={emojiPickerOpen}
              onOpenChange={(open) =>
                dispatchMessageUi({ type: "patch", patch: { emojiPickerOpen: open } })
              }
              side="top"
              align="start"
              width={272}
              className="p-1.5"
              trigger={
                <ReaderActionIcon
                  tone={Type.TERTIARY}
                  aria-label="Add emoji"
                  icon={Icon.Smile}
                  disabled={isBusy || isSendingReply}
                />
              }
            >
                <div className="grid grid-cols-10 gap-1">
                  {COMMON_EMOJI.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      className="flex items-center justify-center cursor-pointer rounded-md p-0.5 text-base hover:bg-[var(--bg-cell-hover)] transition-colors"
                      onClick={() => {
                        dispatchMessageUi({ type: "appendReplyText", value: emoji });
                        dispatchMessageUi({
                          type: "patch",
                          patch: { emojiPickerOpen: false },
                        });
                        textareaRef.current?.focus();
                      }}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
            </DropdownPanel>
            <ReaderActionIcon
              tone={Type.TERTIARY}
              aria-label="Attach file"
              icon={Icon.PaperClip}
              disabled={isBusy || isSendingReply}
              onClick={() => fileInputRef.current?.click()}
            />
            <ReaderActionButton
              tone={Type.PRIMARY}
              aria-label="Send reply"
              className="ml-auto"
              disabled={
                !canReply ||
                isSendingReply ||
                (Boolean(onSendReply) && !replyText.trim())
              }
              icon={Icon.Send}
              onClick={() =>
                void handleSendReply().catch((error) =>
                  log.error("Failed to send reply", error),
                )
              }
            >
              Send
            </ReaderActionButton>
          </div>
        </div>
      ) : (
        <CollapsedReplyBar controller={controller} view={view} replyTo={replyTo} />
      )}
    </div>
  );
}

function CollapsedReplyBar({
  controller,
  view,
  replyTo,
}: {
  controller: MessageReaderController;
  view: MessageReaderViewModel;
  replyTo: string | null;
}) {
  const { fileInputRef, dispatchMessageUi, isBusy, isMobile, canReply, props } = controller;
  const { onReply, onForward, onMove, onDelete } = props;
  const { otherMailboxes, isInTrash } = view;
  const expandReply = () =>
    dispatchMessageUi({ type: "patch", patch: { isReplyExpanded: true } });

  return (
    <div className="flex items-center gap-1">
      <div className={cn(READER_BLOCK_CLASS, "flex h-14 min-w-0 flex-1 items-center gap-0.5 pr-2 max-md:h-12 max-md:pr-1")}>
        <button
          type="button"
          data-test="message-reply"
          onClick={replyTo ? expandReply : onReply}
          className="h-full min-w-0 flex-1 cursor-text truncate rounded-[inherit] pl-5 text-left text-[15.5px] text-muted-foreground max-md:text-base"
        >
          {replyTo ? `Reply to ${replyTo}…` : "Reply…"}
        </button>
        <ReaderActionIcon
          disabled={!canReply}
          icon={Icon.Forward}
          onClick={onForward}
          aria-label="Forward"
        />
        {isMobile ? null : (
          <ReaderActionIcon
            aria-label="Attach file to reply"
            icon={Icon.PaperClip}
            onClick={() => {
              if (!replyTo) {
                onReply();
                return;
              }
              expandReply();
              fileInputRef.current?.click();
            }}
          />
        )}
      </div>
      {isMobile ? (
        <>
          <MessageReaderMoveMenu
            mailboxes={otherMailboxes}
            disabled={isBusy}
            side="top"
            onMove={onMove}
          />
          <ReaderActionIcon
            disabled={isBusy}
            icon={Icon.Trash}
            onClick={onDelete}
            aria-label={isInTrash ? "Delete permanently" : "Move to trash"}
          />
        </>
      ) : null}
    </div>
  );
}
