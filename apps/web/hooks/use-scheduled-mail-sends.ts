"use client";

import { useQueryClient } from "@tanstack/react-query";
import { resolveMailServerPolicy } from "@workspace/calendar-core";
import type { MailConnection } from "@/hooks/use-mail-vacation-response";
import { mailQueryKeys } from "@/lib/mail/mail-query-keys";

import { useScheduledMailSends as useSends } from "@workspace/calendar-client/use-scheduled-mail-sends";

/** Pending scheduled sends, kept in memory only; Drafts and Sent follow through the mailbox sync. */
export function useScheduledMailSends(
  connection: MailConnection | null,
  userId: string | null,
  draftsMailboxId: string | null,
) {
  const queryClient = useQueryClient();
  const queryKey = mailQueryKeys.scheduledSends(userId);
  const canHoldSends = connection
    ? resolveMailServerPolicy({ session: connection.session })
        .maxDelayedSendSeconds > 0
    : false;

  const refresh = () => queryClient.invalidateQueries({ queryKey });
  return useSends(
    connection,
    draftsMailboxId,
    Boolean(connection && userId) && canHoldSends,
    queryKey,
    refresh,
    refresh,
  );
}
