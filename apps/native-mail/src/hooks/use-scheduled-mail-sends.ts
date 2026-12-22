import { getPrimaryMailboxId } from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { useScheduledMailSends as useSends } from "@workspace/calendar-client/use-scheduled-mail-sends";
import { useMailConnection } from "./use-mail-connection";

/** Pending scheduled sends, held in memory only (never in the offline snapshot); Drafts and Sent follow through mail sync. */
export function useScheduledMailSends() {
  const connection = useMailConnection();
  const runtime = connection.runtime ?? null;
  const sends = useSends(
    runtime,
    runtime ? getPrimaryMailboxId(runtime.mailboxes, "drafts") : null,
    (runtime?.mailServerPolicy.maxDelayedSendSeconds ?? 0) > 0,
    QUERY_KEYS.mailScheduledSends(),
    QUERY_KEYS.mailMessagesAll(),
  );
  return {
    ...sends,
    loading: connection.connecting || sends.loading,
    loadFailed: connection.failed || sends.loadFailed,
    retry: () => (connection.failed ? connection.retry() : sends.reload()),
  };
}
