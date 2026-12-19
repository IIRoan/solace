import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type { JmapSession, ScheduledMailSend } from "@workspace/calendar-core";
import type { JmapMailClient } from "./jmap-mail-client";

const NO_SENDS: ScheduledMailSend[] = [];

type Connection = {
  client: Pick<
    JmapMailClient,
    "listScheduledSends" | "cancelHeldSubmission" | "moveCanceledSendToDrafts"
  >;
  session: JmapSession;
};

/** Pending sends stay in memory only, outside the offline snapshot. */
export function useScheduledMailSends(
  connection: Connection | null,
  draftsMailboxId: string | null,
  enabled: boolean,
  queryKey: QueryKey,
  afterCancel: () => void | Promise<void>,
  afterMove: () => void | Promise<void>,
) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey,
    queryFn: () => {
      if (!connection) throw new Error("Mail is not ready yet.");
      return connection.client.listScheduledSends(connection.session);
    },
    enabled,
    staleTime: 60_000,
  });

  const cancel = useMutation({
    mutationFn: (send: ScheduledMailSend) => {
      if (!connection || !draftsMailboxId)
        throw new Error("Mail is not ready yet.");
      return connection.client.cancelHeldSubmission(connection.session, {
        submissionId: send.submissionId,
        copyEmailId: send.emailId,
        draftsMailboxId,
      });
    },
    onMutate: async (send) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<ScheduledMailSend[]>(queryKey);
      queryClient.setQueryData<ScheduledMailSend[]>(queryKey, (current) =>
        (current ?? []).filter(
          (entry) => entry.submissionId !== send.submissionId,
        ),
      );
      return { previous };
    },
    onError: (_error, _send, context) =>
      queryClient.setQueryData(queryKey, context?.previous),
    onSettled: afterCancel,
  });

  const moveToDrafts = useMutation({
    mutationFn: (send: ScheduledMailSend) => {
      if (!connection || !draftsMailboxId)
        throw new Error("Mail is not ready yet.");
      return connection.client.moveCanceledSendToDrafts(connection.session, {
        copyEmailId: send.emailId,
        draftsMailboxId,
      });
    },
    onSettled: afterMove,
  });

  return {
    sends: query.data ?? NO_SENDS,
    loading:
      Boolean(connection) && query.isPending && query.fetchStatus !== "idle",
    loadError: query.error,
    cancel: cancel.mutateAsync,
    moveToDrafts: moveToDrafts.mutateAsync,
    cancelingId: cancel.isPending
      ? (cancel.variables?.submissionId ?? null)
      : null,
  };
}
