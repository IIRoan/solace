import { addDays, format } from "date-fns";
import {
  eventOverlapsCalendarDay,
  utcToPickerDate,
  type EventDateInput,
} from "@workspace/calendar-core";

const AGENDA_DAYS = 3;

export type AgendaDay<Event> = { day: Date; label: string; events: Event[] };

function dayLabel(day: Date, offset: number): string {
  if (offset === 0) return "Today";
  return offset === 1 ? "Tomorrow" : format(day, "EEEE");
}

/** One day's events: all-day ones lead, then by start. */
export function listDayEvents<Event extends EventDateInput>(
  events: readonly Event[],
  day: Date,
  timezone: string,
): Event[] {
  return events
    .filter((event) => eventOverlapsCalendarDay(event, day, timezone))
    .sort(
      (left, right) =>
        Number(right.allDay === true) - Number(left.allDay === true) ||
        new Date(left.start).getTime() - new Date(right.start).getTime(),
    );
}

/** The first days with something planned in the week ahead; all-day events lead each day. */
export function buildUpcomingAgenda<Event extends EventDateInput>(
  events: readonly Event[],
  now: Date,
  timezone: string,
  lookaheadDays: number,
): AgendaDay<Event>[] {
  const today = utcToPickerDate(now, timezone);
  const days: AgendaDay<Event>[] = [];
  for (let offset = 0; offset < lookaheadDays && days.length < AGENDA_DAYS; offset++) {
    const day = addDays(today, offset);
    const dayEvents = listDayEvents(events, day, timezone);
    if (dayEvents.length > 0) days.push({ day, label: dayLabel(day, offset), events: dayEvents });
  }
  return days;
}
