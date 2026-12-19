import { queryOptions } from "@tanstack/react-query";
import { CALENDARS_QUERY_KEY, type ApiError, type Calendar } from "@workspace/calendar-core";
import { calendarApiService } from "./calendar-api-service";

export function calendarsQueryOptions() {
  return queryOptions<Calendar[], ApiError>({
    queryKey: CALENDARS_QUERY_KEY,
    queryFn: () => calendarApiService.getCalendars(),
  });
}
