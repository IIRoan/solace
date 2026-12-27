"use client";

import {
  createCalendarMap,
  createVisibleCalendarIdSet,
  formatClockTime,
  getAgendaEventTimes,
  isCancelledCalendarEvent,
  resolveTimezone,
  transformCalendarEvents,
  wallClockToUtc,
} from "@workspace/calendar-core";
import {
  getColorSwatchValue,
  useCalendarContext,
  type CalendarEvent,
} from "@workspace/ui/components/calendar";
import { cn } from "@workspace/ui/lib/utils";
import { useCommandPalette } from "@/components/command-palette-context";
import { useNow } from "@/hooks/use-now";
import { useSettings } from "@/hooks/use-settings";
import { UPCOMING_DAYS, useUpcomingEvents } from "@/hooks/use-upcoming-events";
import { useUserTimeFormat } from "@/hooks/use-user-time-format";
import { buildUpcomingAgenda } from "@/lib/upcoming-agenda";

const EVENTS_PER_DAY = 4;

const ROW_CLASS =
  "flex h-[42px] w-full cursor-pointer items-center gap-[13px] rounded-xl px-3.5 text-left text-[15px] transition-colors duration-150 outline-none hover:bg-hover/60 focus-visible:ring-2 focus-visible:ring-ring";

/** What is planned next, from the calendars shown on the grid. */
export function UpcomingAgenda() {
  const now = useNow();
  const { settings } = useSettings();
  const timeFormat = useUserTimeFormat();
  const timezone = resolveTimezone(settings?.timezone);
  const { data: upcoming = [] } = useUpcomingEvents();
  const { calendars, isCalendarVisible, setCurrentDate, setCurrentView } = useCalendarContext();
  const { openEventEditor, panelEvent } = useCommandPalette();

  const events = transformCalendarEvents(
    upcoming,
    createCalendarMap(calendars),
    createVisibleCalendarIdSet(calendars, isCalendarVisible),
  ).filter((event) => !isCancelledCalendarEvent(event));
  const days = buildUpcomingAgenda<CalendarEvent>(events, now, timezone, UPCOMING_DAYS);

  return days.map(({ day, label, events: dayEvents }) => (
    <section key={day.toISOString()} aria-label={label} className="flex flex-col gap-1">
      <h3 className="px-3.5 pt-3 text-[13.5px] font-medium text-muted-foreground">{label}</h3>
      {dayEvents.slice(0, EVENTS_PER_DAY).map((event) => {
        const past = event.end <= now;
        const time = getAgendaEventTimes(event, day, timezone, (instant) =>
          formatClockTime(instant, timezone, timeFormat),
        );
        return (
          <button
            key={event.id}
            type="button"
            data-selected={panelEvent?.id === event.id || undefined}
            onClick={() => openEventEditor(event, { eventViewMode: "view" })}
            className={cn(ROW_CLASS, "data-selected:bg-muted")}
          >
            <span
              aria-hidden
              className={cn("size-[11px] shrink-0 rounded-[4px]", past && "opacity-50")}
              style={{ backgroundColor: getColorSwatchValue(event.color ?? "blue") }}
            />
            <span className={cn("min-w-0 flex-1 truncate", past && "text-muted-foreground")}>
              {event.title || "Untitled event"}
            </span>
            <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
              {time.start === "Until" ? `Until ${time.end}` : time.start}
            </span>
          </button>
        );
      })}
      {dayEvents.length > EVENTS_PER_DAY ? (
        <button
          type="button"
          onClick={() => {
            setCurrentDate(wallClockToUtc(day, 12, 0, timezone));
            setCurrentView("day");
          }}
          className={cn(ROW_CLASS, "h-9 text-sm text-muted-foreground")}
        >
          {dayEvents.length - EVENTS_PER_DAY} more
          <span className="sr-only"> on {label}</span>
        </button>
      ) : null}
    </section>
  ));
}
