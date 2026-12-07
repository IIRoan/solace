import { useQuery } from "@tanstack/react-query";
import { CALENDARS_QUERY_KEY, findNextEvent, type Calendar, type CalendarEvent } from "@workspace/calendar-core";
import { useUnlockedUserId } from "@/hooks/use-unlocked-user-id";
import { useUpcomingEvents } from "@/hooks/use-upcoming-events";
import { calendarApiService } from "@/lib/calendar-api-service";

/** The event running now or starting next within a week, for views outside Calendar. */
export function useNextEvent(now: Date): { event: CalendarEvent; calendar: Calendar | null } | null {
  const userId = useUnlockedUserId();
  const { data: events } = useUpcomingEvents();
  const { data: calendars } = useQuery({
    queryKey: CALENDARS_QUERY_KEY,
    queryFn: () => calendarApiService.getCalendars(),
    enabled: userId !== null,
  });
  const event = events ? findNextEvent(events, now) : null;
  if (!event) return null;
  return { event, calendar: calendars?.find((entry) => entry.id === event.calendarId) ?? null };
}
