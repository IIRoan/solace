import { useQuery } from "@tanstack/react-query";
import { useUnlockedUserId } from "@/hooks/use-unlocked-user-id";
import { calendarApiService } from "@/lib/calendar-api-service";
import { webQueryKeys } from "@/lib/query-keys";

const DAY_MS = 24 * 60 * 60 * 1000;
export const UPCOMING_DAYS = 7;

/** Events from yesterday, so every zone's whole today is in it, to a week ahead, decrypted on the device. */
export function useUpcomingEvents() {
  const userId = useUnlockedUserId();
  return useQuery({
    queryKey: webQueryKeys.upcomingEvents(userId),
    queryFn: async () => {
      const now = Date.now();
      const { events } = await calendarApiService.getEvents(
        new Date(now - DAY_MS),
        new Date(now + UPCOMING_DAYS * DAY_MS),
      );
      return events;
    },
    enabled: userId !== null,
  });
}
