import { useCallback, useMemo, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  RECENT_CONTACTS_QUERY_KEY,
  addManualContact,
  createEmptyRecentContactsPayload,
  filterContactsList,
  recordRecentContactUsage,
  resolveRecipientSuggestions,
  removeContact,
  updateContactDetails,
  type ContactDetailsPatch,
  type ManualContactInput,
  type RecentContactContext,
  type RecentContactEntry,
  type RecentContactUsageInput,
  type RecentContactsPayload,
} from "@workspace/calendar-core";
import {
  readRecentContacts,
  writeRecentContacts,
} from "@workspace/calendar-client";
import { calendarApiService } from "@workspace/native-core/lib/api";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { useE2ee } from "@workspace/native-core/providers/E2eeProvider";

const RECORD_DEBOUNCE_MS = 500;

export function useRecentContacts(options?: {
  query?: string;
  excludeEmails?: string[];
  limit?: number;
}) {
  const { user } = useAuth();
  const { isEnabled, isReady, runWithAccountKey } = useE2ee();
  const queryClient = useQueryClient();
  const recordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingEntriesRef = useRef<
    { entries: RecentContactUsageInput[]; context: RecentContactContext }[]
  >([]);

  const isAvailable = isEnabled;

  const recentContactsQuery = useQuery<RecentContactsPayload>({
    queryKey: RECENT_CONTACTS_QUERY_KEY,
    queryFn: async () => {
      const loaded = await runWithAccountKey((accountKey, e2ee) =>
        readRecentContacts(calendarApiService, accountKey, e2ee),
      );
      return loaded ?? createEmptyRecentContactsPayload();
    },
    enabled: Boolean(user) && isAvailable && isReady,
    staleTime: 60_000,
    retry: 2,
  });

  const payload = recentContactsQuery.data ?? null;

  const query = options?.query;
  const limit = options?.limit;
  const excludeKey = (options?.excludeEmails ?? []).join("\0");
  const suggestions = useMemo<RecentContactEntry[]>(() => {
    return resolveRecipientSuggestions(payload, {
      query,
      excludeEmails: excludeKey ? excludeKey.split("\0") : undefined,
      limit,
    });
  }, [payload, query, excludeKey, limit]);

  const mutatePayload = useCallback(
    async (
      updater: (current: RecentContactsPayload) => RecentContactsPayload,
    ) => {
      if (!isAvailable) return false;

      let saved = false;
      await runWithAccountKey(async (accountKey, e2ee) => {
        const current = await readRecentContacts(calendarApiService, accountKey, e2ee);
        const next = updater(current);
        await writeRecentContacts(calendarApiService, accountKey, e2ee, next);
        saved = true;
        queryClient.setQueryData(RECENT_CONTACTS_QUERY_KEY, next);
      });
      return saved;
    },
    [isAvailable, queryClient, runWithAccountKey],
  );

  const updateContact = useCallback(
    async (email: string, patch: ContactDetailsPatch) => {
      return mutatePayload((current) => updateContactDetails(current, email, patch));
    },
    [mutatePayload],
  );

  const removeContactByEmail = useCallback(
    async (email: string) => {
      return mutatePayload((current) => removeContact(current, email));
    },
    [mutatePayload],
  );

  const addContact = useCallback(
    async (input: ManualContactInput) => {
      if (!isAvailable) return false;

      let saved = false;
      await runWithAccountKey(async (accountKey, e2ee) => {
        const current = await readRecentContacts(calendarApiService, accountKey, e2ee);
        const next = addManualContact(current, input);
        if (!next) return;
        await writeRecentContacts(calendarApiService, accountKey, e2ee, next);
        saved = true;
        queryClient.setQueryData(RECENT_CONTACTS_QUERY_KEY, next);
      });
      return saved;
    },
    [isAvailable, queryClient, runWithAccountKey],
  );

  const flushPendingRecords = useCallback(async () => {
    const pending = pendingEntriesRef.current.splice(0);
    if (pending.length === 0) {
      return;
    }

    await runWithAccountKey(async (accountKey, e2ee) => {
      let current = await readRecentContacts(calendarApiService, accountKey, e2ee);

      for (const batch of pending) {
        current = recordRecentContactUsage(current, batch.entries, batch.context);
      }

      await writeRecentContacts(calendarApiService, accountKey, e2ee, current);
      queryClient.setQueryData(RECENT_CONTACTS_QUERY_KEY, current);
    });
  }, [queryClient, runWithAccountKey]);

  const recordUsage = useCallback(
    (entries: RecentContactUsageInput[], context: RecentContactContext) => {
      if (!isAvailable || entries.length === 0) {
        return;
      }

      pendingEntriesRef.current.push({ entries, context });

      if (recordTimerRef.current) {
        clearTimeout(recordTimerRef.current);
      }

      recordTimerRef.current = setTimeout(() => {
        recordTimerRef.current = null;
        // A failed flush drops this debounced batch; recents re-record on next use.
        void flushPendingRecords().catch(() => undefined);
      }, RECORD_DEBOUNCE_MS);
    },
    [flushPendingRecords, isAvailable],
  );

  const { refetch } = recentContactsQuery;
  const refresh = useCallback(async () => {
    await refetch();
  }, [refetch]);

  return {
    payload,
    suggestions,
    contacts: useMemo(() => filterContactsList(payload), [payload]),
    filterContacts: filterContactsList,
    recordUsage,
    updateContact,
    removeContact: removeContactByEmail,
    addContact,
    refresh,
    isLoading: recentContactsQuery.isLoading || (isAvailable && !isReady),
    isError: recentContactsQuery.isError,
    isAvailable,
    isReady,
  };
}
