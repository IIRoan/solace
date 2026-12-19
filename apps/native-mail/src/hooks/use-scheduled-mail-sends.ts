import { getPrimaryMailboxId } from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { useMailAccount, useMailRuntime } from "../lib/mail/use-mail";

import { useScheduledMailSends as useSends } from "@workspace/calendar-client/use-scheduled-mail-sends";

/** Pending scheduled sends, held in memory only (never in the offline snapshot); Drafts and Sent follow through mail sync. */
export function useScheduledMailSends() {
  const accountQuery = useMailAccount();
  const runtime =
    useMailRuntime(accountQuery.data?.provisioned ?? false).data ?? null;
  return useSends(
    runtime,
    runtime ? getPrimaryMailboxId(runtime.mailboxes, "drafts") : null,
    (runtime?.mailServerPolicy.maxDelayedSendSeconds ?? 0) > 0,
    QUERY_KEYS.mailScheduledSends(),
    QUERY_KEYS.mailMessagesAll(),
  );
}
