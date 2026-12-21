import { useQuery } from "@tanstack/react-query";
import { senderLogoQueryKey, SOLACE_LOGO_DOMAIN } from "@workspace/calendar-core";
import type { CalendarApiService } from "./calendar-api-service";

const DAY_MS = 24 * 60 * 60_000;

/** Only domains approved by senderLogoDomainFor reach this lookup. */
export async function resolveSenderLogo(
  api: Pick<CalendarApiService, "getMailSenderLogo">,
  domain: string | null | undefined,
): Promise<string | null> {
  if (!domain) return null;
  if (domain !== SOLACE_LOGO_DOMAIN) return api.getMailSenderLogo(domain);
  const { default: logos } = await import("./sender-logos.json");
  return logos.solace;
}

export function useSenderLogo(
  api: Pick<CalendarApiService, "getMailSenderLogo">,
  domain: string | null | undefined,
): string | null {
  const query = useQuery({
    queryKey: senderLogoQueryKey(domain),
    queryFn: () => resolveSenderLogo(api, domain),
    enabled: Boolean(domain),
    staleTime: DAY_MS,
    gcTime: DAY_MS,
    retry: false,
  });
  return query.data ?? null;
}
