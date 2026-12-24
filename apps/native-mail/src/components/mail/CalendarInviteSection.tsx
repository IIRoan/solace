import {
  describeMailInviteTime,
  type InvitationResponseStatus,
  type MailCalendarInvite,
  type TimeFormat,
} from "@workspace/calendar-core";
import type { useMailCalendarInvitation } from "@/hooks/use-mail-calendar-invitation";
import { MailPageActions, MailPageButton, MailPageLine, MailPageSection, MailPageTile } from "./MailPage";

const ANSWERS = [
  ["accepted", "Going"],
  ["tentative", "Maybe"],
  ["declined", "No"],
] as const;

/** The event an invitation or cancellation is about, at the top of its mail's page. */
export function CalendarInviteSection({
  invite,
  invitation,
  senderNotice,
  timezone,
  timeFormat,
  onRespond,
  onRemove,
  onOpenEvent,
}: {
  invite: MailCalendarInvite;
  invitation: ReturnType<typeof useMailCalendarInvitation>;
  /** Which address the organiser will see, when it is not the one they wrote to. */
  senderNotice: string | null;
  timezone: string;
  timeFormat: TimeFormat;
  onRespond: (status: InvitationResponseStatus) => void;
  onRemove: () => void;
  onOpenEvent: (eventId: string) => void;
}) {
  const { currentCalendarInviteEvent, invitationStatus, inviteDeclined, inviteResponsePending } = invitation;
  const event = currentCalendarInviteEvent?.event ?? null;
  const loading = currentCalendarInviteEvent?.loading ?? false;
  const error = currentCalendarInviteEvent?.error ?? null;
  const cancelled = invite.method === "CANCEL";
  const struck = cancelled || inviteDeclined;
  const time = describeMailInviteTime(invite, timezone, timeFormat);

  return (
    <MailPageSection
      leading={
        <MailPageTile icon="calendar" weekday={time?.weekday} day={time?.day} color={struck ? null : (event?.color ?? "blue")} />
      }
      title={invite.title}
      titleStruck={struck}
      lines={
        <>
          {time ? <MailPageLine struck={struck}>{time.when}</MailPageLine> : null}
          {invite.location ? <MailPageLine struck={struck}>{invite.location}</MailPageLine> : null}
          {error ? (
            <MailPageLine tone="error">{error}</MailPageLine>
          ) : loading ? (
            <MailPageLine busy>{cancelled ? "Checking your calendar…" : "Adding to your calendar…"}</MailPageLine>
          ) : cancelled ? (
            <MailPageLine>
              {event
                ? "The organiser cancelled this event. It stays on your calendar until you remove it."
                : "The organiser cancelled this event, and it is no longer on your calendar."}
            </MailPageLine>
          ) : inviteDeclined ? (
            <MailPageLine>You declined, so it was removed from your calendar.</MailPageLine>
          ) : senderNotice ? (
            <MailPageLine>{senderNotice}</MailPageLine>
          ) : null}
        </>
      }
    >
      {struck || loading || error ? null : (
        <MailPageActions>
          {ANSWERS.map(([answer, label]) => {
            const selected = invitationStatus === answer;
            return (
              <MailPageButton
                key={answer}
                grow
                label={label}
                icon={selected ? "check" : undefined}
                selected={selected}
                loading={inviteResponsePending === answer}
                disabled={inviteResponsePending !== null}
                onPress={() => onRespond(answer)}
              />
            );
          })}
        </MailPageActions>
      )}
      {event && !loading && (cancelled || !struck) ? (
        <MailPageActions>
          {cancelled ? (
            <MailPageButton destructive icon="trash-2" label="Remove from calendar" onPress={onRemove} />
          ) : (
            <MailPageButton icon="external-link" label="Open event" onPress={() => onOpenEvent(event.id)} />
          )}
        </MailPageActions>
      ) : null}
    </MailPageSection>
  );
}
