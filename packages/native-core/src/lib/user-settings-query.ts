import { queryOptions } from "@tanstack/react-query";
import { calendarApiService } from "./api";
import { QUERY_KEYS } from "./query-keys";

export function userSettingsQueryOptions() {
  return queryOptions({
    queryKey: QUERY_KEYS.settings(),
    queryFn: () => calendarApiService.getUserSettings(),
    staleTime: 5 * 60 * 1000,
  });
}
