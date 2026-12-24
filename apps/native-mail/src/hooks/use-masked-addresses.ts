import { useMaskedAddresses as useAddresses } from "@workspace/calendar-client/use-masked-addresses";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { useMailConnection } from "./use-mail-connection";

export function useMaskedAddresses() {
  const connection = useMailConnection();
  const addresses = useAddresses(connection.runtime ?? null, QUERY_KEYS.mailMaskedAddresses());
  return {
    ...addresses,
    loading: connection.connecting || (Boolean(connection.runtime) && addresses.loading),
    loadFailed: connection.failed || addresses.loadFailed,
    retry: () => (connection.failed ? connection.retry() : addresses.reload()),
  };
}
