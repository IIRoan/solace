import { useQuery } from "@tanstack/react-query";
import { senderLogoQueryKey } from "@workspace/calendar-core";
import type { CalendarApiService } from "./calendar-api-service";

const DAY_MS = 24 * 60 * 60_000;

/** The verified logo for a domain the caller got from `senderLogoDomainFor`, kept in memory only. */
export function useSenderLogo(
  api: Pick<CalendarApiService, "getMailSenderLogo">,
  domain: string | null | undefined,
): string | null {
  const query = useQuery({
    queryKey: senderLogoQueryKey(domain),
    queryFn: () => api.getMailSenderLogo(domain ?? ""),
    enabled: Boolean(domain),
    staleTime: DAY_MS,
    gcTime: DAY_MS,
    retry: false,
  });
  return query.data ?? null;
}
