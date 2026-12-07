"use client";

import { CalendarDays, Paperclip } from "lucide-react";
import {
  resolveLabelDisplayColor,
  resolveMailMessageContext,
  type MailThreadParticipant,
} from "@workspace/calendar-core";
import { cn } from "@workspace/ui/lib/utils";
import { RecipientPopover } from "../recipient-popover";
import { READER_COLUMN_CLASS } from "./constants";
import { MailSecurityBadge } from "./mail-security-badge";
import { MessageReaderHeaderAttachments } from "./message-reader-header-attachments";
import type {
  MessageReaderController,
  MessageReaderViewModel,
} from "../use-message-reader-controller";

const META_ITEM_CLASS = "inline-flex min-h-6 items-center gap-2";
const META_ICON_CLASS = "size-4 shrink-0 text-muted-foreground";

export function MessageReaderTitle({
  controller,
  view,
}: {
  controller: MessageReaderController;
  view: MessageReaderViewModel;
}) {
  const { detailsBeside, messageLabels, displayAttachmentItems, props } = controller;
  const {
    orderedConversationMessages,
    threadSubject,
    threadDateRange,
    threadParticipants,
    threadAttachments,
  } = view;
  const threadCount = orderedConversationMessages.length;
  const fileCount = Math.max(threadAttachments.length, displayAttachmentItems.length);

  if (detailsBeside) {
    return (
      <div className={cn(READER_COLUMN_CLASS, "shrink-0 pt-3.5 pb-0.5")}>
        <h2 className="text-[29px] leading-[1.2] font-semibold text-balance text-foreground [overflow-wrap:anywhere]">
          {threadSubject || "(No subject)"}
        </h2>
      </div>
    );
  }

  return (
    <div className={cn(READER_COLUMN_CLASS, "shrink-0 pt-6 pb-5 max-md:pt-2")}>
      <h2 className="text-[29px] leading-[1.2] font-semibold text-balance text-foreground [overflow-wrap:anywhere] max-md:text-[27px] max-md:leading-[1.18] max-md:font-[650]">
        {threadSubject || "(No subject)"}
      </h2>
      <div className="mt-3.5 flex flex-wrap items-center gap-x-6 gap-y-1.5 text-[14.5px] text-[var(--text-secondary)] empty:hidden max-md:mt-2.5 max-md:gap-x-[18px]">
        {messageLabels.map((label) => (
          <span key={label.id} className={META_ITEM_CLASS}>
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: resolveLabelDisplayColor(label.color) }}
            />
            {label.name}
          </span>
        ))}
        <MailSecurityBadge
          messageState={view.messageState}
          accountEncryptedAtRest={props.accountEncryptedAtRest}
          signatureVerificationState={props.signatureVerificationState}
          senderKeyTrustState={props.senderKeyTrustState}
          senderEmail={props.message?.from?.[0]?.email}
          readState={props.readState ?? "pending"}
          messageContext={resolveMailMessageContext(view.message, props.mailboxes)}
        />
        {fileCount > 0 ? (
          <span className={cn(META_ITEM_CLASS, "tabular-nums")}>
            <Paperclip aria-hidden className={META_ICON_CLASS} />
            {fileCount === 1 ? "1 file" : `${fileCount} files`}
          </span>
        ) : null}
        {threadCount > 1 && threadDateRange ? (
          <span className={cn(META_ITEM_CLASS, "tabular-nums")}>
            <CalendarDays aria-hidden className={META_ICON_CLASS} />
            {threadDateRange}
          </span>
        ) : null}
        {threadCount > 1 ? <ThreadParticipants participants={threadParticipants} /> : null}
      </div>
      {threadAttachments.length > 0 ? (
        <div className="mt-4">
          <MessageReaderHeaderAttachments
            controller={controller}
            attachments={threadAttachments}
            label="In this thread"
          />
        </div>
      ) : null}
    </div>
  );
}

const VISIBLE_PARTICIPANTS = 4;

export function ThreadParticipants({
  participants,
}: {
  participants: MailThreadParticipant[];
}) {
  const hidden = participants.slice(VISIBLE_PARTICIPANTS);
  return (
    <ul
      aria-label="People in this thread"
      className="m-0 flex min-w-0 list-none flex-wrap items-center gap-x-1.5 p-0"
    >
      {participants.slice(0, VISIBLE_PARTICIPANTS).map((participant, index, shown) => (
        <li key={participant.email} className="inline-flex min-w-0 items-center">
          <RecipientPopover
            name={participant.isSelf ? "You" : participant.name}
            email={participant.email}
            className="max-w-40 truncate"
          />
          {index < shown.length - 1 || hidden.length > 0 ? <span aria-hidden>,</span> : null}
        </li>
      ))}
      {hidden.length > 0 ? (
        <li
          title={hidden
            .map((participant) => participant.name ?? participant.email)
            .join(", ")}
          className="tabular-nums text-muted-foreground"
        >
          +{hidden.length}
        </li>
      ) : null}
    </ul>
  );
}
