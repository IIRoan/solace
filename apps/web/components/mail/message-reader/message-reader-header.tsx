"use client";

import {
  formatDateTimeLabel,
  resolveTimezone,
} from "@workspace/calendar-core";
import { Clock } from "lucide-react";
import { cn } from "@workspace/ui/lib/utils";
import { SenderAvatar } from "@/components/mail/mail-avatar";
import { RecipientPopover } from "@/components/mail/recipient-popover";
import { MailSignatureBadge, MailSignerPrompt } from "./mail-signature-badge";
import { AuthResultsBadge } from "@/components/mail/auth-results-badge";
import { formatMessageDate } from "@/components/mail/mail-helpers";
import { READER_COLUMN_CLASS } from "./constants";
import { MessageReaderMobileActionsDrawer } from "./message-reader-mobile-actions-drawer";
import { MessageReaderRecipients } from "./message-reader-recipients";
import { MessageReaderUnsubscribeLine } from "./message-reader-unsubscribe";
import type {
  MessageReaderController,
  MessageReaderViewModel,
} from "@/components/mail/use-message-reader-controller";

export function MessageReaderHeader({
  controller,
  view,
}: {
  controller: MessageReaderController;
  view: MessageReaderViewModel;
}) {
  const { isMobile, message } = controller;
  const { senderEmail, enrichedSender } = view;
  const address = senderEmail && enrichedSender.name?.trim() ? enrichedSender.email : null;

  return (
    <div className={cn(READER_COLUMN_CLASS, "flex shrink-0 flex-col gap-3")}>
      <div className="flex items-center gap-[15px] max-md:items-start max-md:gap-[13px]">
        <SenderAvatar
          email={senderEmail}
          name={enrichedSender.name ?? undefined}
          message={message}
          className="size-[46px] shrink-0 max-md:size-11"
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-w-0 items-center gap-1.5">
            {senderEmail ? (
              <>
                <RecipientPopover
                  name={enrichedSender.name}
                  email={enrichedSender.email}
                  className="truncate text-[16.5px] leading-[1.35] font-semibold max-md:text-[17px]"
                />
                <AuthResultsBadge message={view.message} security={controller.props} />
              </>
            ) : (
              <span className="truncate text-[16.5px] font-semibold">Unknown sender</span>
            )}
          </div>
          <div className="flex min-w-0 items-center gap-2 text-[14.5px] text-muted-foreground">
            {address ? <span className="min-w-0 truncate">{address}</span> : null}
            <MessageReaderRecipients summary={view.recipients} />
          </div>
          <MailSignatureBadge controller={controller} view={view} />
        </div>
        <MessageReaderDate controller={controller} />
      </div>
      <MessageReaderSenderActions controller={controller} />
      {isMobile && (
        <MessageReaderMobileActionsDrawer controller={controller} view={view} />
      )}
    </div>
  );
}

export function MessageReaderSenderActions({ controller }: { controller: MessageReaderController }) {
  const { message, props } = controller;
  return (
    <>
      {message && props.readState === "decrypted" && props.onReviewSigner ? (
        <MailSignerPrompt key={message.id} review={props.onReviewSigner} signature={props.signatureVerificationState} />
      ) : null}
      <MessageReaderUnsubscribeLine controller={controller} />
    </>
  );
}

export function MessageReaderDate({ controller }: { controller: MessageReaderController }) {
  const { detailsBeside, isMobile, message, props } = controller;
  const { timeFormat, timezone } = props;
  const receivedAt = message?.receivedAt;
  if (!receivedAt) return null;
  const fullDate = formatDateTimeLabel(new Date(receivedAt), resolveTimezone(timezone), timeFormat);
  return (
    <time
      dateTime={receivedAt}
      title={fullDate}
      className={cn("text-[14.5px] tabular-nums", detailsBeside
        ? "inline-flex min-h-6 items-center gap-2"
        : "shrink-0 self-start pt-0.5 text-muted-foreground")}
    >
      {detailsBeside && <Clock className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
      {isMobile ? formatMessageDate(receivedAt, timeFormat, timezone ?? undefined) : fullDate}
    </time>
  );
}
