import type { ComponentType, ReactNode } from "react";
import {
  EVENT_CONTENT_UNAVAILABLE_MESSAGE,
  findEventCallLink,
  formatClockTimeRange,
  formatEventCountdown,
  formatEventDayLine,
  formatParticipantStatus,
  getEventLinkLabel,
  getEventLocationMapQuery,
  hasOptionalEventParticipants,
  isCancelledCalendarEvent,
  resolveTimeFormat,
  resolveTimezone,
  utcToPickerDate,
  type EventCategory,
  type EventParticipantInput,
} from "@workspace/calendar-core";
import { formatEventDescription, getColorSwatchValue } from "@workspace/ui/components/calendar";
import { Button } from "@workspace/ui/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@workspace/ui/components/ui/popover";
import {
  AlertTriangle,
  AlignLeft,
  Bell,
  CloudDownload,
  MapPin,
  RefreshCw,
  Repeat,
  Server,
  Tag,
  Video,
} from "lucide-react";
import { cn } from "@workspace/ui/lib/utils";

import { useNow } from "@/hooks/use-now";
import { stopEventPropagation } from "@/lib/event-propagation";
import { formatReminderMinutes } from "@/lib/event-editor-view-model";
import type { UserSettings } from "@/lib/types/calendar";
import { SolaceAvatar } from "../solace-avatar";
import type { EventEditorFormState } from "./types";

function SyncedEventInfoBadge() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Synced from external calendar"
          className="tap-target inline-flex items-center justify-center size-5 rounded-md text-foreground/60 hover:text-foreground hover:bg-hover/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={stopEventPropagation}
        >
          <RefreshCw className="size-3" strokeWidth={2.25} aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        className="w-72 p-0 overflow-hidden"
        onClick={stopEventPropagation}
      >
        <div className="flex items-start gap-3 px-3.5 py-3 border-b border-border/60">
          <div className="flex items-center justify-center size-8 shrink-0 rounded-md bg-foreground/5 text-foreground/70">
            <RefreshCw className="size-4" strokeWidth={2.25} aria-hidden />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-medium leading-tight">
              Synced event
            </div>
            <p className="text-xs text-muted-foreground mt-0.5 leading-snug">
              This event is mirrored from an external calendar provider.
            </p>
          </div>
        </div>
        <div className="px-3.5 py-3 space-y-2.5">
          <div className="flex items-start gap-2.5">
            <CloudDownload
              className="size-3.5 mt-0.5 text-foreground/70 shrink-0"
              aria-hidden
            />
            <div className="min-w-0">
              <div className="text-xs font-medium leading-tight">
                Source of truth lives elsewhere
              </div>
              <p className="text-[11px] text-muted-foreground leading-snug mt-0.5">
                Changes made on the original provider flow back into Solace on
                the next sync.
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <Server
              className="size-3.5 mt-0.5 text-foreground/70 shrink-0"
              aria-hidden
            />
            <div className="min-w-0">
              <div className="text-xs font-medium leading-tight">
                Stored on Solace during sync
              </div>
              <p className="text-[11px] text-muted-foreground leading-snug mt-0.5">
                Title, time, location and description are pulled in so Solace can
                render the event and trigger reminders.
              </p>
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function DetailRow({
  children,
  destructive,
  icon: Icon,
  label,
}: {
  children: ReactNode;
  destructive?: boolean;
  icon: ComponentType<{ className?: string }>;
  label: string;
}) {
  return (
    <div className="flex gap-[15px] text-[15px] leading-normal max-md:gap-4 max-md:text-base">
      <dt className={cn("mt-0.5 text-muted-foreground", destructive && "text-destructive")}>
        <span className="sr-only">{label}</span>
        <Icon aria-hidden className="size-[18px]" />
      </dt>
      <dd className="min-w-0 flex-1 break-words">{children}</dd>
    </div>
  );
}

function EventWhen({
  allDay,
  cancelled,
  eventForm,
  settings,
}: {
  allDay: boolean;
  cancelled: boolean;
  eventForm: EventEditorFormState;
  settings: UserSettings | null | undefined;
}) {
  const now = useNow();
  const timezone = resolveTimezone(settings?.timezone);
  const event = eventForm.selectedEvent;
  const start = event ? new Date(event.start) : null;
  const end = event ? new Date(event.end) : null;
  const countdown =
    start && end && !allDay && !cancelled ? formatEventCountdown(start, end, now) : null;

  return (
    <div className="mt-2 text-base leading-normal text-muted-foreground tabular-nums max-md:text-[17px]">
      <div>
        {formatEventDayLine(
          eventForm.eventStartDate,
          eventForm.eventEndDate,
          utcToPickerDate(now, timezone),
        )}
      </div>
      <div className="flex flex-wrap gap-x-3">
        {allDay || !start || !end
          ? "All day"
          : formatClockTimeRange(start, end, timezone, resolveTimeFormat(settings?.timeFormat))}
        {countdown ? <span className="font-[550] text-accent">{countdown}</span> : null}
      </div>
    </div>
  );
}

export function EventLocationRow({ location }: { location: string }) {
  const mapQuery = getEventLocationMapQuery(location);
  return (
    <DetailRow icon={MapPin} label="Location">
      {location}
      {mapQuery ? (
        <a
          href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(mapQuery)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="block w-fit text-sm text-accent underline underline-offset-2 hover:text-accent/80"
        >
          Open in OpenStreetMap
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      ) : null}
    </DetailRow>
  );
}

export function EventRemindersRow({ minutes }: { minutes: number[] }) {
  return (
    <DetailRow icon={Bell} label="Reminders">
      {minutes.map((entry) => `${formatReminderMinutes(entry)} before`).join(", ")}
    </DetailRow>
  );
}

type EventGuest = EventParticipantInput & { image?: string | null };

export function GuestList({ guests }: { guests: EventGuest[] }) {
  return (
    <section aria-label="Guests">
      <h4 className="mt-7 mb-2 text-[13.5px] font-medium text-muted-foreground">Guests</h4>
      <ul>
        {guests.map((guest) => {
          const organizer = guest.role === "organizer";
          const name = guest.displayName || guest.email;
          const detail = [organizer ? "Organizer" : null, name === guest.email ? null : guest.email]
            .filter(Boolean)
            .join(" · ");
          return (
            <li key={guest.email} className="flex min-h-[50px] items-center gap-[13px] leading-[1.35]">
              <SolaceAvatar
                email={guest.email}
                name={guest.displayName}
                src={guest.image}
                className="size-[34px]"
                title={name}
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px]" title={name}>
                  {name}
                </div>
                {detail ? (
                  <div className="truncate text-[13.5px] text-muted-foreground" title={detail}>
                    {detail}
                  </div>
                ) : null}
              </div>
              {organizer && (guest.status ?? "pending") === "pending" ? null : (
                <span className="shrink-0 text-sm text-muted-foreground">
                  {formatParticipantStatus(guest.status)}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function EventEditorReadView({
  answer,
  categories,
  eventForm,
  participantItems,
  recurrenceSummary,
  reminderMinutes,
  settings,
}: {
  answer: ReactNode;
  categories: EventCategory[];
  eventForm: EventEditorFormState;
  participantItems: EventGuest[];
  recurrenceSummary: string;
  reminderMinutes: number[];
  settings: UserSettings | null | undefined;
}) {
  const event = eventForm.selectedEvent;
  const isCancelled = event ? isCancelledCalendarEvent(event) : false;
  const categoryId = eventForm.eventCategoryId || event?.categoryId || null;
  const category = categoryId
    ? (categories.find((entry) => entry.id === categoryId) ?? event?.category ?? null)
    : null;
  const callLink = isCancelled
    ? null
    : findEventCallLink({
        location: eventForm.eventLocation,
        description: eventForm.eventDescription,
      });

  return (
    <>
      <div className="flex items-start gap-3">
        <h3
          className={cn(
            "min-w-0 flex-1 text-[26px] leading-[1.2] font-semibold break-words max-md:text-[29px] max-md:font-[650]",
            isCancelled && "text-muted-foreground line-through",
          )}
        >
          {eventForm.eventTitle || "Untitled event"}
        </h3>
        {event?.id && event.isSynced ? (
          <div className="flex h-8 shrink-0 items-center">
            <SyncedEventInfoBadge />
          </div>
        ) : null}
      </div>
      <EventWhen
        allDay={eventForm.eventAllDay}
        cancelled={isCancelled}
        eventForm={eventForm}
        settings={settings}
      />
      {event?.contentUnavailable ? (
        <p className="mt-3 text-sm text-muted-foreground">{EVENT_CONTENT_UNAVAILABLE_MESSAGE}</p>
      ) : null}
      {answer}

      <dl className="mt-[26px] grid gap-[15px] empty:hidden max-md:gap-4">
        {isCancelled ? (
          <DetailRow icon={AlertTriangle} label="Status" destructive>
            <div className="text-destructive">Cancelled event</div>
            <div className="text-sm text-muted-foreground">
              The organiser cancelled this event. It stays on your calendar until you remove it.
            </div>
          </DetailRow>
        ) : null}
        {callLink ? (
          <DetailRow icon={Video} label="Video call">
            <div className="flex min-h-9 items-center gap-3">
              <Button asChild size="sm" className="shadow-none max-md:h-11">
                <a
                  href={callLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Join video call on ${getEventLinkLabel(callLink)} (opens in a new tab)`}
                >
                  Join
                </a>
              </Button>
              <span className="min-w-0 truncate text-sm text-muted-foreground">
                {getEventLinkLabel(callLink)}
              </span>
            </div>
          </DetailRow>
        ) : null}
        {eventForm.eventLocation ? (
          <EventLocationRow location={eventForm.eventLocation} />
        ) : null}
        {eventForm.isRecurring && eventForm.recurrenceRule ? (
          <DetailRow icon={Repeat} label="Repeats">
            {recurrenceSummary}
          </DetailRow>
        ) : null}
        {reminderMinutes.length > 0 ? (
          <EventRemindersRow minutes={reminderMinutes} />
        ) : eventForm.notificationsLoading ? (
          <DetailRow icon={Bell} label="Reminders">
            <span className="text-muted-foreground">Loading reminders…</span>
          </DetailRow>
        ) : null}
        {category ? (
          <DetailRow icon={Tag} label="Category">
            <span className="inline-flex max-w-full items-center gap-2.5">
              <span
                aria-hidden
                className="size-[11px] shrink-0 rounded-[4px]"
                style={{ backgroundColor: getColorSwatchValue(category.color) }}
              />
              <span className="min-w-0 break-words">{category.name}</span>
            </span>
          </DetailRow>
        ) : null}
        {eventForm.eventDescription ? (
          <DetailRow icon={AlignLeft} label="Description">
            <div className="whitespace-pre-wrap">
              {formatEventDescription(eventForm.eventDescription)}
            </div>
          </DetailRow>
        ) : null}
      </dl>

      {hasOptionalEventParticipants(participantItems) ? (
        <GuestList guests={participantItems} />
      ) : null}
    </>
  );
}
