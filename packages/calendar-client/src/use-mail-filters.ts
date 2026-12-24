import { useMutation, useMutationState, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import {
  MAIL_FILTERS_SAVE_FAILED,
  mailErrorMessage,
  senderChangeDone,
  senderEntryList,
  senderRemovalDone,
  withPendingMailFilterChanges,
  withSavedMailFilterChange,
  type MailFilterChange,
  type MailFilters,
  type SenderListName,
} from "@workspace/calendar-core";

/** A platform's JMAP client and session, as sender lists and rules need them. */
export type MailFilterConnection<Session> = {
  client: {
    getMailFilters: (session: Session) => Promise<MailFilters>;
    /** Null once the change is saved but the filters can't be read back. */
    changeMailFilters: (session: Session, change: MailFilterChange) => Promise<MailFilters | null>;
  };
  session: Session;
};

export type MailFilterToasts = {
  saved: (message: string, undo: () => void) => void;
  failed: (message: string) => void;
};

/** Blocked and allowed senders and rules as the mail server holds them, with changes on their way already applied. */
export function useMailFilterController<Session>(
  queryKey: QueryKey,
  connection: MailFilterConnection<Session> | null,
  toasts: MailFilterToasts,
) {
  const queryClient = useQueryClient();
  const requireConnection = () => {
    if (!connection) throw new Error("Mail is not ready yet.");
    return connection;
  };
  // Sign-out empties the cache while a save may still be running; a later session's entry is another object.
  const cached = () => queryClient.getQueryCache().find({ queryKey, exact: true });

  const query = useQuery({
    queryKey,
    queryFn: () => {
      const { client, session } = requireConnection();
      return client.getMailFilters(session);
    },
    enabled: connection !== null,
    // Another device may have changed them, and nothing pushes that.
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const mutation = useMutation({
    mutationKey: queryKey,
    scope: { id: "mail-filters" },
    mutationFn: (change: MailFilterChange) => {
      const { client, session } = requireConnection();
      return client.changeMailFilters(session, change);
    },
    onMutate: cached,
    onSuccess: async (stored, change, entry) => {
      if (!entry || cached() !== entry) return;
      if (!stored) {
        // The server has the change, so it stays on screen even when its lists can't be read for now.
        queryClient.setQueryData<MailFilters>(queryKey, (shown) => shown && withSavedMailFilterChange(shown, change));
        return queryClient.invalidateQueries({ queryKey, exact: true });
      }
      // A read that began before this save would bring the old lists back.
      await queryClient.cancelQueries({ queryKey, exact: true });
      if (cached() === entry) queryClient.setQueryData(queryKey, stored);
    },
    onError: (_error, _change, entry) => {
      if (entry && cached() === entry) void queryClient.invalidateQueries({ queryKey, exact: true });
    },
  });
  const pending = useMutationState({
    filters: { mutationKey: queryKey, exact: true, status: "pending" },
    select: ({ state }) => state.variables as MailFilterChange,
  });
  const filters = query.data ? withPendingMailFilterChanges(query.data, pending) : null;

  /** Saves a change, also when its screen closed meanwhile; a refusal is shown as a toast. */
  const save = (change: MailFilterChange, onSaved?: () => void): void => {
    const entry = cached();
    const isOpen = () => entry !== undefined && cached() === entry;
    void mutation.mutateAsync(change).then(
      () => (isOpen() ? onSaved?.() : undefined),
      (error: unknown) => (isOpen() ? toasts.failed(mailErrorMessage(error, MAIL_FILTERS_SAVE_FAILED)) : undefined),
    );
  };

  const setSender = (entry: string, list: SenderListName | null, onSaved?: () => void): void => {
    const before = filters ? senderEntryList(filters, entry) : null;
    save({ type: "sender", entry, list }, () => {
      onSaved?.();
      toasts.saved(senderChangeDone(entry, list), () => save({ type: "sender", entry, list: before }));
    });
  };

  /** Takes an entry out of the list it is shown in; the other list is left alone. */
  const removeSender = (entry: string, list: SenderListName): void => {
    // Two devices can have listed it twice; then the list that decided its mail is the one to restore.
    const before = (filters && senderEntryList(filters, entry)) ?? list;
    save({ type: "removeSender", entry, list }, () =>
      toasts.saved(senderRemovalDone(entry, list), () => save({ type: "sender", entry, list: before })),
    );
  };

  return {
    filters,
    loadFailed: query.isError,
    retry: () => void query.refetch().catch(() => undefined),
    save,
    setSender,
    removeSender,
    /** Also true for a save another screen started. */
    saving: pending.length > 0,
  };
}

export type MailFilterController = ReturnType<typeof useMailFilterController>;
