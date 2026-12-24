import { useQuery } from "@tanstack/react-query";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { ensureVaultLoaded } from "@/lib/mail/mail-crypto";
import { holdsRetiredAccountKey } from "@/lib/mail/mail-trust";

/** Whether this account ever replaced a key; the vault can still be opening when a page asks. */
export function useHoldsOlderKeys(): boolean {
  const { data } = useQuery({
    queryKey: QUERY_KEYS.mailOlderKeys(),
    queryFn: async () =>
      (await ensureVaultLoaded()).decryptionKeys.length > 1 || holdsRetiredAccountKey(),
    staleTime: Infinity,
  });
  return data ?? false;
}
