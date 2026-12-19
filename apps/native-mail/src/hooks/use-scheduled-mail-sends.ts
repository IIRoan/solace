import { useQueryClient } from "@tanstack/react-query";
import { getPrimaryMailboxId } from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { useMailAccount, useMailRuntime } from "../lib/mail/use-mail";

import { useScheduledMailSends as useSends } from "@workspace/calendar-client/use-scheduled-mail-sends";

/** Pending scheduled sends, held in memory only (never in the offline snapshot); Drafts and Sent follow through mail sync. */
export function useScheduledMailSends() {
  const queryClient = useQueryClient();
  const accountQuery = useMailAccount();
  const runtime =
    useMailRuntime(accountQuery.data?.provisioned ?? false).data ?? null;
  const queryKey = QUERY_KEYS.mailScheduledSends();

  const refreshMessages = () =>
    queryClient
      .invalidateQueries({ queryKey: QUERY_KEYS.mailMessagesAll() })
      .catch(() => undefined);
  return useSends(
    runtime,
    runtime ? getPrimaryMailboxId(runtime.mailboxes, "drafts") : null,
    (runtime?.mailServerPolicy.maxDelayedSendSeconds ?? 0) > 0,
    queryKey,
    () => {
      queryClient.invalidateQueries({ queryKey }).catch(() => undefined);
      return refreshMessages();
    },
    refreshMessages,
  );
}
