import { queryOptions } from "@tanstack/react-query";
import { loadEventSearchCorpus } from "@workspace/calendar-client";
import { calendarApiService } from "@/lib/calendar-api-service";
import { webQueryKeys } from "@/lib/query-keys";

export function calendarCorpusQueryOptions(accountId: string | null) {
  return queryOptions({
    queryKey: webQueryKeys.unifiedSearchCalendarCorpus(accountId),
    queryFn: ({ signal }) =>
      loadEventSearchCorpus(calendarApiService, { includeExceptions: true }, signal),
    staleTime: 30_000,
  });
}
