"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import {
  describeMailInviteTime,
  formatClockTime,
  formatPickerDate,
  isMailInvitationStagingCalendar,
  hasOptionalEventParticipants,
  resolveTimezone,
  storedEventId,
  type CalendarEvent,
} from "@workspace/calendar-core";
import { getColorSwatchValue } from "@workspace/ui/components/calendar";
import { Button } from "@workspace/ui/components/ui/button";
import { SimpleTooltip } from "@workspace/ui/components/ui/tooltip";
import { cn } from "@workspace/ui/lib/utils";
import { useMailEventDetails } from "@/hooks/use-mail-event-details";
import { CALENDAR_HOME_PATH } from "@/lib/app-routes";
import { EventLocationRow, EventRemindersRow, GuestList } from "@/components/event-editor/event-editor-read-view";
import type { MessageReaderController, MessageReaderViewModel } from "@/components/mail/use-message-reader-controller";
import { describeReminder } from "./describe-message";
import { InviteAnswer, InviteNote, RemoveCancelledButton } from "./message-reader-calendar-cards";
import { DETAILS_ROW_CLASS, DetailsSection } from "./message-reader-details-section";
import { MAIL_PAGE_BUTTON_CLASS } from "./mail-page";

function calendarEventHref(eventId: string) {
  return `${CALENDAR_HOME_PATH}?eventId=${encodeURIComponent(eventId)}`;
}

/** The event an invitation, cancellation or reminder is about, as Calendar shows it; null for any other mail. */
export function resolveMailEventKind(controller: MessageReaderController): "invite" | "cancel" | "reminder" | null {
  const { mailCalendarInvite: invite, isEventReminderEmail, linkedCalendarEvent } = controller;
  if (invite?.method === "REQUEST") return "invite";
  if (invite?.method === "CANCEL") return "cancel";
  return isEventReminderEmail && linkedCalendarEvent ? "reminder" : null;
}

export function MessageReaderEventDetails({
  controller,
  view,
}: {
  controller: MessageReaderController;
  view: MessageReaderViewModel;
}) {
  const kind = resolveMailEventKind(controller);
  if (kind === "reminder") return <ReminderEventDetails controller={controller} view={view} />;
  return kind ? <InviteEventDetails controller={controller} cancelled={kind === "cancel"} /> : null;
}

function InviteEventDetails({ controller, cancelled }: { controller: MessageReaderController; cancelled: boolean }) {
  const { mailCalendarInvite: invite, currentCalendarInviteEvent, inviteDeclined, props } = controller;
  if (!invite) return null;
  const struck = cancelled || inviteDeclined;
  const time = describeMailInviteTime(invite, resolveTimezone(props.timezone), props.timeFormat);

  return (
    <EventDetails
      controller={controller}
      label={cancelled ? "Cancelled event" : "Event invitation"}
      event={currentCalendarInviteEvent?.event ?? null}
      title={invite.title}
      when={time?.lines ?? []}
      location={invite.location}
      struck={struck}
      note={<InviteNote controller={controller} cancelled={cancelled} />}
      action={cancelled ? <RemoveCancelledButton controller={controller} /> : struck ? null : <InviteAnswer controller={controller} />}
    />
  );
}

function ReminderEventDetails({
  controller,
  view,
}: {
  controller: MessageReaderController;
  view: MessageReaderViewModel;
}) {
  const { linkedCalendarEvent } = controller;
  const reminder = view.eventReminderView;
  if (!linkedCalendarEvent) return null;
  const state = reminder ? null : describeReminder({ ...linkedCalendarEvent, reminder });

  return (
    <EventDetails
      controller={controller}
      label="Event reminder"
      event={reminder ? linkedCalendarEvent.event : null}
      title={reminder?.title ?? state?.title ?? "Event reminder"}
      when={reminder ? [reminder.eventDate, reminder.eventTime] : []}
      location={reminder?.location}
      struck={false}
      note={state?.details}
      action={
        linkedCalendarEvent.onRetry ? (
          <Button variant="secondary" className={MAIL_PAGE_BUTTON_CLASS} onClick={linkedCalendarEvent.onRetry}>
            Try again
          </Button>
        ) : null
      }
    />
  );
}

function EventDetails({
  controller,
  label,
  event,
  title,
  when,
  location,
  struck,
  note,
  action,
}: {
  controller: MessageReaderController;
  label: string;
  event: CalendarEvent | null;
  title: string;
  when: string[];
  location?: string | null;
  struck: boolean;
  note: ReactNode;
  action?: ReactNode;
}) {
  const timezone = resolveTimezone(controller.props.timezone);
  const { calendar, reminderMinutes, day, dayEvents } = useMailEventDetails(event, timezone);
  const filed = calendar && !isMailInvitationStagingCalendar(calendar) ? calendar : null;
  const guests = event?.participants ?? [];
  const strikeClass = struck ? "line-through" : undefined;

  return (
    <section aria-label={label}>
      <div className="-mt-1 flex h-9 items-center gap-2 text-[14.5px] text-muted-foreground">
        <span
          aria-hidden
          className="size-3 shrink-0 rounded-[4px]"
          style={{ backgroundColor: getColorSwatchValue(event?.color ?? calendar?.color ?? "blue") }}
        />
        <span className="min-w-0 flex-1 truncate">{filed?.name ?? label}</span>
        {event && !struck ? (
          <SimpleTooltip content="Open in Calendar">
            <Link
              href={calendarEventHref(event.id)}
              aria-label="Open event in Calendar"
              className="-mr-2 flex size-9 shrink-0 items-center justify-center rounded-[10px] transition-colors hover:bg-hover hover:text-foreground pointer-coarse:size-11"
            >
              <ExternalLink aria-hidden className="size-[17px]" />
            </Link>
          </SimpleTooltip>
        ) : null}
      </div>
      <h3
        className={cn(
          "mt-3 text-[26px] leading-[1.2] font-semibold [overflow-wrap:anywhere]",
          struck && "text-muted-foreground line-through",
        )}
      >
        {title || "Untitled event"}
      </h3>
      <div className={cn("mt-2 text-base leading-normal text-muted-foreground tabular-nums empty:hidden", strikeClass)}>
        {when.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
      <div className="mt-3 text-[14.5px] leading-normal text-[var(--text-secondary)] empty:hidden">{note}</div>
      <div className="mt-[18px] grid empty:hidden">{action}</div>
      <dl className="mt-[22px] grid gap-[15px] empty:hidden">
        {location ? <EventLocationRow location={location} /> : null}
        {reminderMinutes.length > 0 && !struck ? <EventRemindersRow minutes={reminderMinutes} /> : null}
      </dl>
      {hasOptionalEventParticipants(guests) ? (
        <GuestList
          guests={guests.map((guest) => ({
            email: guest.email,
            displayName: guest.displayName ?? undefined,
            role: guest.role,
            status: guest.status,
            image: guest.image,
          }))}
        />
      ) : null}
      {event && day && !struck && dayEvents.length > 0 ? (
        <DetailsSection title={`Your ${formatPickerDate(day, "EEEE")}`}>
          <ul className="-mx-3 flex list-none flex-col gap-1">
            {dayEvents.map((entry) => {
              const current = storedEventId(entry.id) === storedEventId(event.id);
              return (
                <li key={entry.id}>
                  <Link
                    href={calendarEventHref(entry.id)}
                    aria-current={current ? "true" : undefined}
                    className={cn(DETAILS_ROW_CLASS, "flex min-h-[38px] items-center gap-3 px-3 text-[15px] pointer-coarse:min-h-11")}
                  >
                    <span
                      aria-hidden
                      className="size-[11px] shrink-0 rounded-[4px]"
                      style={{ backgroundColor: getColorSwatchValue(entry.color ?? calendar?.color ?? "blue") }}
                    />
                    <span className={cn("min-w-0 flex-1 truncate", current && "font-[550]")}>
                      {entry.title || "Untitled event"}
                    </span>
                    <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
                      {entry.allDay ? "All day" : formatClockTime(entry.start, timezone, controller.props.timeFormat)}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </DetailsSection>
      ) : null}
    </section>
  );
}
