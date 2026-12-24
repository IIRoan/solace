import { useMailFilterController } from "@workspace/calendar-client/use-mail-filters";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { useMailAccount, useMailRuntime } from "@/lib/mail/use-mail";

/** Blocked and allowed senders and rules, read from and saved to the mail server. */
export function useMailFilters() {
  const { toast } = useToast();
  const userId = useAuth().user?.id ?? null;
  const accountQuery = useMailAccount();
  const provisioned = accountQuery.data?.provisioned ?? false;
  const runtimeQuery = useMailRuntime(provisioned);
  const controller = useMailFilterController(
    QUERY_KEYS.mailFilters(userId),
    userId ? (runtimeQuery.data ?? null) : null,
    {
      saved: (message, undo) => toast(message, "success", { action: { label: "Undo", onPress: undo } }),
      failed: (message) => toast(message, "error"),
    },
  );

  return {
    ...controller,
    provisioned: accountQuery.isPending || provisioned,
    loadFailed: accountQuery.isError || runtimeQuery.isError || controller.loadFailed,
    retry: () => {
      if (accountQuery.isError) void accountQuery.refetch().catch(() => undefined);
      else if (runtimeQuery.isError) void runtimeQuery.refetch().catch(() => undefined);
      else controller.retry();
    },
  };
}

export type MailFiltersController = ReturnType<typeof useMailFilters>;
