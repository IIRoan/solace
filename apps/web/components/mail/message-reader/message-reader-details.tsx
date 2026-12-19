"use client";

import Link from "next/link";
import { CalendarPlus, Mail, Search, SquarePen, Users } from "lucide-react";
import {
  isCurrentUserMailAddress,
  isReservedSystemEmail,
  resolveLabelDisplayColor,
} from "@workspace/calendar-core";
import { Button } from "@workspace/ui/components/ui/button";
import { cn } from "@workspace/ui/lib/utils";
import { toast } from "@workspace/ui/lib/toast";
import { CALENDAR_HOME_PATH } from "@/lib/app-routes";
import { setNewEventSeed } from "@/lib/new-event-seed";
import { AuthResultsBadge } from "@/components/mail/auth-results-badge";
import { SenderAvatar } from "@/components/mail/mail-avatar";
import { getMailComposeBridge } from "@/components/mail/mail-compose-bridge";
import { formatMessageDate } from "@/components/mail/mail-helpers";
import { RecipientPopover } from "@/components/mail/recipient-popover";
import type { MessageReaderController, MessageReaderViewModel } from "@/components/mail/use-message-reader-controller";
import { ConversationMessageMenu } from "./conversation-message-menu";
import { describeThreadMessage } from "./describe-message";
import { MAIL_PAGE_BUTTON_CLASS } from "./mail-page";
import { MailSignatureBadge } from "./mail-signature-badge";
import { MessageReaderContentControls } from "./message-reader-body";
import { DETAILS_ROW_CLASS, DetailsSection } from "./message-reader-details-section";
import { MessageReaderEventDetails, resolveMailEventKind } from "./message-reader-event-details";
import { MessageReaderDate, MessageReaderSenderActions } from "./message-reader-header";
import { MessageReaderHeaderAttachments } from "./message-reader-header-attachments";
import { MessageReaderRecipients } from "./message-reader-recipients";
import { MessageReaderSimpleLoginSection } from "./message-reader-simplelogin";
import { ThreadParticipants } from "./message-reader-title";
import { ReaderSkeleton, SkeletonBar } from "./reader-loading";

type DetailsProps = { controller: MessageReaderController; view: MessageReaderViewModel };

/** Everything Solace knows about the open mail, on its own sheet beside it. */
export function MessageReaderDetails({ controller, view }: DetailsProps) {
  const event = resolveMailEventKind(controller);
  const person = event ? null : resolvePerson({ controller, view });
  return (
    <aside
      aria-label="Message details"
      className="w-[clamp(320px,28.5%,372px)] shrink-0 overflow-y-auto overscroll-contain rounded-sheet bg-card p-6 [scrollbar-width:thin]"
    >
      {person ? (
        <PersonDetails controller={controller} person={person} />
      ) : (
        <MessageReaderEventDetails controller={controller} view={view} />
      )}
      <DetailsSection title="About this mail">
        <AboutMail key={view.message.id} controller={controller} view={view} showSender={person?.email !== view.senderEmail} />
      </DetailsSection>
      {controller.isConversationLoading ? <DetailsPending /> : <LoadedDetails controller={controller} view={view} />}
    </aside>
  );
}

/** Where the files and the conversation will be while the conversation loads. */
function DetailsPending() {
  return (
    <ReaderSkeleton className="mt-7 flex flex-col gap-2">
      <SkeletonBar width="28%" className="mb-0.5" />
      <span className="block h-14 rounded-xl bg-foreground/[0.08]" />
      <span className="block h-14 rounded-xl bg-foreground/[0.08]" />
    </ReaderSkeleton>
  );
}

function LoadedDetails({ controller, view }: DetailsProps) {
  const files = view.threadAttachments.length > 0 ? view.threadAttachments : controller.displayAttachmentItems;
  return (
    <>
      <MessageReaderSimpleLoginSection controller={controller} details />
      {files.length > 0 ? (
        <DetailsSection title={files.length === 1 ? "1 file" : `${files.length} files`}>
          <MessageReaderHeaderAttachments controller={controller} attachments={files} stacked />
        </DetailsSection>
      ) : null}
      {view.orderedConversationMessages.length > 1 ? (
        <DetailsSection title="Conversation">
          <ConversationMessages controller={controller} view={view} />
        </DetailsSection>
      ) : null}
    </>
  );
}

/** Who the mail is with: its sender, or the first person it went to when it is the user's own. */
function resolvePerson({ controller, view }: DetailsProps) {
  const { message, props } = controller;
  const sender = { email: view.enrichedSender.email, name: view.enrichedSender.name };
  if (!isCurrentUserMailAddress(sender.email, props.accountEmail)) return sender;
  return message?.to?.find((recipient) => !isCurrentUserMailAddress(recipient.email, props.accountEmail)) ?? sender;
}

function PersonDetails({ controller, person }: {
  controller: MessageReaderController;
  person: ReturnType<typeof resolvePerson>;
}) {
  const { email, name } = person;
  const displayName = name?.trim() || email || "Unknown sender";
  const onSearchAddress = controller.props.onSearchAddress;

  const compose = () => {
    const bridge = getMailComposeBridge();
    if (!bridge) {
      toast.error("Couldn't start a new message. Reload Mail and try again.");
      return;
    }
    bridge.seedNewMessage({ email, name });
  };

  return (
    <section aria-label={displayName}>
      <SenderAvatar email={email} name={name ?? undefined} message={controller.message} className="size-16" />
      <div className="mt-3 text-[21px] leading-tight font-semibold [overflow-wrap:anywhere]">
        {email ? <RecipientPopover email={email} name={name} className="max-w-full" /> : displayName}
      </div>
      {email && displayName !== email ? (
        <p className="mt-1 text-[14.5px] text-muted-foreground [overflow-wrap:anywhere]">{email}</p>
      ) : null}
      {email ? (
        <div className="mt-[18px] grid auto-cols-fr grid-flow-col gap-1.5">
          <Button
            variant="secondary"
            onClick={compose}
            aria-label={`Mail ${displayName}`}
            className={cn(MAIL_PAGE_BUTTON_CLASS, "px-0")}
          >
            <SquarePen aria-hidden className="size-4" />
            Mail
          </Button>
          {isReservedSystemEmail(email) ? null : (
            <Button asChild variant="secondary" className={cn(MAIL_PAGE_BUTTON_CLASS, "px-0")}>
              <Link
                href={CALENDAR_HOME_PATH}
                onNavigate={() => setNewEventSeed({ guest: { email, name } })}
                aria-label={`Event with ${displayName}`}
              >
                <CalendarPlus aria-hidden className="size-4" />
                Event
              </Link>
            </Button>
          )}
          {onSearchAddress ? (
            <Button
              variant="secondary"
              onClick={() => onSearchAddress(email)}
              aria-label={`Search mail from ${displayName}`}
              className={cn(MAIL_PAGE_BUTTON_CLASS, "px-0")}
            >
              <Search aria-hidden className="size-4" />
              Search
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** The whole conversation, newest first; the open message is the filled row. */
function ConversationMessages({ controller, view }: DetailsProps) {
  const { props } = controller;
  const { accountEmail, conversationPreviews, onConversationMessageDelete, onConversationMessageMarkUnread } = props;
  const showActions = Boolean(onConversationMessageDelete || onConversationMessageMarkUnread);

  return (
    <ul className="-mx-3 flex list-none flex-col gap-1">
      {[...view.orderedConversationMessages].reverse().map((threadMessage) => {
        const current = threadMessage.id === view.message.id;
        const { email, name, label, isRead, preview } = describeThreadMessage(
          threadMessage,
          accountEmail,
          conversationPreviews,
        );
        return (
          <li key={threadMessage.id} className="group/message relative">
            <button
              type="button"
              data-message-id={threadMessage.id}
              aria-current={current ? "true" : undefined}
              onClick={current ? undefined : () => props.onSelectConversationMessage?.(threadMessage.id)}
              className={cn(
                DETAILS_ROW_CLASS,
                "flex w-full items-center gap-3 px-3 py-2.5 text-left",
                current ? "cursor-default" : "cursor-pointer",
                showActions && !current && "pointer-coarse:pr-12",
              )}
            >
              <SenderAvatar email={email} name={name} message={threadMessage} className="size-8 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-[14.5px] leading-[1.4]">
                  <span className={cn("min-w-0 truncate", isRead ? "font-[550]" : "font-semibold")}>{label}</span>
                  {isRead ? null : (
                    <span className="size-1.5 shrink-0 rounded-full bg-accent">
                      <span className="sr-only">Unread</span>
                    </span>
                  )}
                  <span
                    className={cn(
                      "ml-auto shrink-0 text-[13.5px] text-muted-foreground tabular-nums",
                      showActions && !current && "pointer-fine:group-focus-within/message:opacity-0 pointer-fine:group-hover/message:opacity-0",
                    )}
                  >
                    {formatMessageDate(threadMessage.receivedAt, props.timeFormat, props.timezone)}
                  </span>
                </span>
                <span className="block truncate text-sm leading-[1.4] text-[var(--text-secondary)]">
                  {preview || "(No body)"}
                </span>
              </span>
            </button>
            {showActions && !current ? (
              <span className="absolute top-2 right-2.5 flex pointer-coarse:top-1/2 pointer-coarse:-translate-y-1/2 pointer-fine:opacity-0 pointer-fine:group-focus-within/message:opacity-100 pointer-fine:group-hover/message:opacity-100 pointer-fine:has-[[data-state=open]]:opacity-100">
                <ConversationMessageMenu
                  messageId={threadMessage.id}
                  isRead={isRead}
                  onDelete={onConversationMessageDelete}
                  onMarkUnread={onConversationMessageMarkUnread}
                />
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function AboutMail({ controller, view, showSender }: DetailsProps & { showSender: boolean }) {
  const { messageLabels } = controller;
  return (
    <div className="flex flex-col items-start gap-2 text-[14.5px] text-[var(--text-secondary)]">
      {showSender && view.senderEmail && (
        <div className="flex w-full items-center gap-2">
          <Mail aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          From <RecipientPopover email={view.senderEmail} className="[overflow-wrap:anywhere]" />
        </div>
      )}
      <MessageReaderRecipients summary={view.recipients} standalone />
      <MessageReaderDate controller={controller} />
      {messageLabels.map((label) => (
        <span key={label.id} className="inline-flex min-h-6 items-center gap-2.5">
          <span
            aria-hidden
            className="mx-1 size-2 shrink-0 rounded-full"
            style={{ backgroundColor: resolveLabelDisplayColor(label.color) }}
          />
          {label.name}
        </span>
      ))}
      <MailSignatureBadge controller={controller} view={view} />
      <AuthResultsBadge message={view.message} security={controller.props} showLabel />
      <MessageReaderSenderActions controller={controller} />
      <MessageReaderContentControls controller={controller} view={view} />
      {view.threadParticipants.length > 2 ? (
        <div className="flex items-start gap-2.5">
          <Users aria-hidden className="mt-1 size-4 shrink-0 text-muted-foreground" />
          <ThreadParticipants participants={view.threadParticipants} />
        </div>
      ) : null}
    </div>
  );
}
