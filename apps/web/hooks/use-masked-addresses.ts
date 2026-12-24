"use client";

import { useMaskedAddresses as useAddresses } from "@workspace/calendar-client/use-masked-addresses";
import type { MailConnection } from "@/hooks/use-mail-vacation-response";
import { mailQueryKeys } from "@/lib/mail/mail-query-keys";

export function useMaskedAddresses(connection: MailConnection | null, userId: string | null) {
  return useAddresses(userId ? connection : null, mailQueryKeys.maskedAddresses(userId));
}
