"use client";

import {
  formatDateTimeLabel,
  getSimpleLoginForward,
  resolveTimezone,
  summarizeMailRecipients,
} from "@workspace/calendar-core";
import { cn } from "@workspace/ui/lib/utils";
import { SenderAvatar } from "../mail-avatar";
import { RecipientPopover } from "../recipient-popover";
import { AuthResultsBadge } from "../auth-results-badge";
import { formatMessageDate } from "../mail-helpers";
import { READER_COLUMN_CLASS } from "./constants";
import { MessageReaderMobileActionsDrawer } from "./message-reader-mobile-actions-drawer";
import { MessageReaderRecipients } from "./message-reader-recipients";
import { MessageReaderUnsubscribeLine } from "./message-reader-unsubscribe";
import type {
  MessageReaderController,
  MessageReaderViewModel,
} from "../use-message-reader-controller";

export function MessageReaderHeader({
  controller,
  view,
}: {
  controller: MessageReaderController;
  view: MessageReaderViewModel;
}) {
  const { isMobile, message, props } = controller;
  const {
    decryptError,
    timeFormat,
    timezone,
    accountEmail,
    accountName,
    identities,
  } = props;
  const { senderEmail, enrichedSender } = view;
  const recipients = summarizeMailRecipients(message, {
    email: accountEmail,
    name: accountName,
    identityEmails: identities.map((identity) => identity.email),
  });
  const fullDate = message.receivedAt
    ? formatDateTimeLabel(new Date(message.receivedAt), resolveTimezone(timezone), timeFormat)
    : null;
  const address = senderEmail && enrichedSender.name?.trim() ? enrichedSender.email : null;

  return (
    <div className={cn(READER_COLUMN_CLASS, "flex shrink-0 flex-col gap-3")}>
      <div className="flex items-center gap-[15px] max-md:gap-[13px]">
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
                <AuthResultsBadge
                  message={message}
                  simpleLoginForward={getSimpleLoginForward(message) !== null}
                />
              </>
            ) : (
              <span className="truncate text-[16.5px] font-semibold">Unknown sender</span>
            )}
          </div>
          <div className="flex min-w-0 items-center gap-2 text-[14.5px] text-muted-foreground">
            {address ? <span className="min-w-0 truncate">{address}</span> : null}
            <MessageReaderRecipients summary={recipients} />
          </div>
        </div>
        {fullDate ? (
          <time
            dateTime={message.receivedAt ?? undefined}
            title={fullDate}
            className="shrink-0 self-start pt-0.5 text-[14.5px] text-muted-foreground tabular-nums"
          >
            {isMobile ? formatMessageDate(message.receivedAt, timeFormat, timezone ?? undefined) : fullDate}
          </time>
        ) : null}
      </div>
      <MessageReaderUnsubscribeLine controller={controller} />

      {isMobile && (
        <MessageReaderMobileActionsDrawer controller={controller} view={view} />
      )}

      {decryptError && (
        <div className="rounded-2xl bg-destructive/10 px-5 py-3 text-sm text-destructive">
          {decryptError}
        </div>
      )}
    </div>
  );
}
