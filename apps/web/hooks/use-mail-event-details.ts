import { useQuery } from "@tanstack/react-query";
import {
  CALENDARS_QUERY_KEY,
  createCalendarMap,
  createVisibleCalendarIdSet,
  eventNotificationsQueryKey,
  formatCalendarDayKey,
  getEventPickerDateRange,
  isCancelledCalendarEvent,
  isUserDeclinedInvitationEvent,
  storedEventId,
  transformCalendarEvents,
  type CalendarEvent,
} from "@workspace/calendar-core";
import { useUnlockedUserId } from "@/hooks/use-unlocked-user-id";
import { calendarApiService } from "@/lib/calendar-api-service";
import { webQueryKeys } from "@/lib/query-keys";
import { listDayEvents } from "@/lib/upcoming-agenda";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The event a mail is about as Calendar knows it: its calendar, its reminders and the rest of its day. */
export function useMailEventDetails(event: CalendarEvent | null, timezone: string) {
  const userId = useUnlockedUserId();
  const eventId = event ? storedEventId(event.id) : "";
  const day = event ? getEventPickerDateRange(event, timezone).startDate : null;
  const dayKey = day ? formatCalendarDayKey(day) : null;

  const { data: calendars } = useQuery({
    queryKey: CALENDARS_QUERY_KEY,
    queryFn: () => calendarApiService.getCalendars(),
    enabled: userId !== null && event !== null,
  });
  const { data: notifications } = useQuery({
    queryKey: eventNotificationsQueryKey(eventId),
    queryFn: () => calendarApiService.getEventNotifications(eventId),
    enabled: userId !== null && event !== null,
  });
  const { data: nearby } = useQuery({
    queryKey: webQueryKeys.dayEvents(userId, dayKey),
    queryFn: async () => {
      // A day either side of the UTC date, so it holds the whole day in every zone.
      const midnight = Date.parse(`${dayKey}T00:00:00Z`);
      const { events } = await calendarApiService.getEvents(
        new Date(midnight - DAY_MS),
        new Date(midnight + 2 * DAY_MS),
      );
      return events;
    },
    enabled: userId !== null && dayKey !== null,
  });

  if (!event || !day) return { calendar: null, reminderMinutes: [], day: null, dayEvents: [] };

  const all = calendars ?? [];
  const planned = transformCalendarEvents(
    nearby ?? [],
    createCalendarMap(all),
    createVisibleCalendarIdSet(all, (id) => all.find((entry) => entry.id === id)?.isVisible !== false),
  ).filter((entry) => !isCancelledCalendarEvent(entry) && !isUserDeclinedInvitationEvent(entry));
  const listed = planned.some((entry) => storedEventId(entry.id) === eventId);
  return {
    calendar: all.find((entry) => entry.id === event.calendarId) ?? null,
    reminderMinutes: (notifications?.data?.notifications ?? [])
      .flatMap((entry) => (entry.notificationType === "email" && entry.isEnabled ? [entry.minutesBefore] : []))
      .sort((left, right) => left - right),
    day,
    dayEvents:
      nearby && calendars
        ? listDayEvents<CalendarEvent>(listed ? planned : [...planned, event], day, timezone)
        : [],
  };
}
