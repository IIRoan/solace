"use client";

import { MaskedAddressesClient } from "@workspace/calendar-client/masked-addresses-client";
import { useMaskedAddresses as useAddresses } from "@workspace/calendar-client/use-masked-addresses";
import type { MailConnection } from "@/hooks/use-mail-vacation-response";
import { mailDemoApiService } from "@/lib/mail/api-service";
import { getMailboxNameCipher } from "@/lib/mail/mailbox-name-cipher";
import { mailQueryKeys } from "@/lib/mail/mail-query-keys";

const client = new MaskedAddressesClient(mailDemoApiService, getMailboxNameCipher);

/** Offered once mail is connected, which shows the account has a mailbox. */
export function useMaskedAddresses(connection: MailConnection | null, userId: string | null) {
  return useAddresses(connection && userId ? client : null, mailQueryKeys.maskedAddresses(userId));
}
