import { useQuery } from "@tanstack/react-query";
import { fetchBridgeAccount } from "@/lib/native-passkey-bridge-action";
import { webQueryKeys } from "@/lib/query-keys";

/** The account the app's hand-off token would add a passkey to; one page load has one token. */
export function useBridgeAccount(token: string | null) {
  return useQuery({
    queryKey: webQueryKeys.passkeyBridgeAccount(),
    queryFn: () => fetchBridgeAccount(token ?? ""),
    enabled: Boolean(token),
    staleTime: Infinity,
    retry: false,
  });
}
