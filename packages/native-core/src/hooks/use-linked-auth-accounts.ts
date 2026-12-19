import { useQuery } from "@tanstack/react-query";
import { linkedAuthAccountsQueryOptions } from "@workspace/calendar-client/account-query-options";
import { authClient } from "@workspace/native-core/lib/auth-client";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";

export function useLinkedAuthAccounts() {
  const { user } = useAuth();
  return useQuery(
    linkedAuthAccountsQueryOptions(authClient, user?.id ?? null),
  );
}
