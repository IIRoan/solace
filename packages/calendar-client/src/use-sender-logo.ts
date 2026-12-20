import { useQuery } from "@tanstack/react-query";
import { senderLogoQueryKey } from "@workspace/calendar-core";
import type { CalendarApiService } from "./calendar-api-service";
import { senderLogoBrands } from "./sender-logo-domains";

const DAY_MS = 24 * 60 * 60_000;

/** Only domains approved by senderLogoDomainFor reach this lookup. Known senders stay on the device. */
export async function resolveSenderLogo(
  api: Pick<CalendarApiService, "getMailSenderLogo">,
  domain: string | null | undefined,
): Promise<string | null> {
  if (!domain) return null;
  let brand = senderLogoBrands.get(domain);
  // Only mail.<company>.<suffix> can borrow artwork. Authentication and BIMI use the full domain.
  if (!brand && domain.startsWith("mail.") && domain.split(".").length === 3) {
    brand = senderLogoBrands.get(domain.slice("mail.".length));
    if (brand === "solace") return null; // Reserved for the exact system mailbox.
  }
  if (!brand) return api.getMailSenderLogo(domain);
  const { default: logos } = await import("./sender-logos.json");
  return logos[brand];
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
