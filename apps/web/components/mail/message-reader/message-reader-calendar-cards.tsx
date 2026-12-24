"use client";

import { CalendarDays, Loader2, Trash2 } from "lucide-react";
import { describeMailInviteTime, getInvitationAnswerNotice, resolveTimezone } from "@workspace/calendar-core";
import { getEventColorStyles } from "@workspace/ui/components/calendar";
import { Button } from "@workspace/ui/components/ui/button";
import { cn } from "@workspace/ui/lib/utils";
import { createLogger } from "@workspace/logger";
import { EventInvitationAnswer } from "@/components/event-editor/event-invitation-answer";
import type { MessageReaderController } from "@/components/mail/use-message-reader-controller";
import { MAIL_PAGE_BUTTON_CLASS, MailPageDateTile, MailPageSection } from "./mail-page";

const log = createLogger("message-reader-calendar-cards");

/** The event an invitation or cancellation is about, at the top of its mail's page. */
export function MessageReaderCalendarCards({
  controller,
}: {
  controller: MessageReaderController;
}) {
  const { mailCalendarInvite: invite, props } = controller;
  if (invite?.method !== "REQUEST" && invite?.method !== "CANCEL") return null;

  const cancelled = invite.method === "CANCEL";
  const struck = cancelled || controller.inviteDeclined;
  const event = controller.currentCalendarInviteEvent?.event ?? null;
  const time = describeMailInviteTime(invite, resolveTimezone(props.timezone), props.timeFormat);

  return (
    <MailPageSection
      label={cancelled ? "Cancelled event" : "Event invitation"}
      leading={
        <MailPageDateTile
          weekday={time?.weekday}
          day={time?.day}
          icon={<CalendarDays className="size-5" />}
          style={getEventColorStyles(event?.color)}
          faded={struck}
        />
      }
      title={<span className={cn(struck && "text-muted-foreground line-through")}>{invite.title}</span>}
      details={
        <>
          {time ? <p className={cn("text-balance tabular-nums", struck && "line-through")}>{time.when}</p> : null}
          {invite.location ? <p className={cn(struck && "line-through")}>{invite.location}</p> : null}
          <InviteNote controller={controller} cancelled={cancelled} />
        </>
      }
      action={
        cancelled ? (
          <RemoveCancelledButton controller={controller} />
        ) : event && !struck ? (
          <Button asChild variant="secondary" className={MAIL_PAGE_BUTTON_CLASS}>
            <a href={`/calendar?eventId=${encodeURIComponent(event.id)}`}>Open event</a>
          </Button>
        ) : null
      }
    >
      {struck ? null : <InviteAnswer controller={controller} />}
    </MailPageSection>
  );
}

export function InviteNote({ controller, cancelled }: { controller: MessageReaderController; cancelled: boolean }) {
  const { currentCalendarInviteEvent: inviteEvent, inviteCancelled, inviteDeclined, props } = controller;
  if (inviteEvent?.error) return <p className="text-destructive">{inviteEvent.error}</p>;
  if (inviteEvent?.loading) {
    return (
      <p className="flex items-center gap-2">
        <Loader2 aria-hidden className="size-3.5 animate-spin" />
        {cancelled ? "Checking your calendar…" : "Adding to your calendar…"}
      </p>
    );
  }
  if (!cancelled) {
    if (inviteDeclined) return <p>You declined, so it was removed from your calendar.</p>;
    const senderNotice = getInvitationAnswerNotice(props.accountEmail, props.identities ?? [], props.message);
    return senderNotice ? <p className="[overflow-wrap:anywhere]">{senderNotice}</p> : null;
  }
  if (inviteCancelled) return <p>Removed from your calendar.</p>;
  return (
    <p>
      {inviteEvent?.event
        ? "The organiser cancelled this event. It stays on your calendar until you remove it."
        : "The organiser cancelled this event, and it is no longer on your calendar."}
    </p>
  );
}

export function RemoveCancelledButton({ controller }: { controller: MessageReaderController }) {
  const { currentCalendarInviteEvent: inviteEvent, inviteCancelled, cancelProcessPending, handleCancelRemove } =
    controller;
  if (!inviteEvent?.event || inviteEvent.loading || inviteCancelled) return null;
  const Icon = cancelProcessPending ? Loader2 : Trash2;

  return (
    <Button
      variant="secondary"
      disabled={cancelProcessPending}
      onClick={() => {
        handleCancelRemove().catch((error: unknown) => log.error("Failed to remove cancelled event", error));
      }}
      className={MAIL_PAGE_BUTTON_CLASS}
    >
      <Icon aria-hidden className={cn("size-4", cancelProcessPending ? "animate-spin" : "text-destructive")} />
      Remove from calendar
    </Button>
  );
}

export function InviteAnswer({ controller }: { controller: MessageReaderController }) {
  const { currentCalendarInviteEvent: inviteEvent, inviteResponsePending, handleInvitationResponse } = controller;
  if (inviteEvent?.loading || inviteEvent?.error) return null;
  const event = inviteEvent?.event;
  const status = event?.participants?.find(
    (participant) => participant.userId === event.userId && participant.role !== "organizer",
  )?.status;

  return (
    <EventInvitationAnswer
      pending={inviteResponsePending}
      status={status === "accepted" || status === "tentative" || status === "declined" ? status : null}
      onRespond={(answer) => {
        handleInvitationResponse(answer).catch((error: unknown) =>
          log.error("Failed to respond to invitation", error),
        );
      }}
    />
  );
}
