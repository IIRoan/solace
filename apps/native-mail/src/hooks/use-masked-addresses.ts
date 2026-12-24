import { MaskedAddressesClient } from "@workspace/calendar-client/masked-addresses-client";
import { useMaskedAddresses as useAddresses } from "@workspace/calendar-client/use-masked-addresses";
import { mailApiService } from "@workspace/native-core/lib/api";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { getMailboxNameCipher } from "@/lib/mail/mailbox-name-cipher";
import { useMailConnection } from "./use-mail-connection";

const client = new MaskedAddressesClient(mailApiService, getMailboxNameCipher);

export function useMaskedAddresses() {
  const connection = useMailConnection();
  const addresses = useAddresses(connection.runtime ? client : null, QUERY_KEYS.mailMaskedAddresses());
  return {
    ...addresses,
    loading: connection.connecting || (Boolean(connection.runtime) && addresses.loading),
    loadFailed: connection.failed || addresses.loadFailed,
    retry: () => (connection.failed ? connection.retry() : addresses.reload()),
  };
}
