"use client";

import { useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createLogger } from "@workspace/logger";
import {
  RECENT_CONTACTS_QUERY_KEY,
  addManualContact,
  filterContactsList,
  recordRecentContactUsage,
  resolveRecipientSuggestions,
  removeContact,
  updateContactDetails,
  type ContactDetailsPatch,
  type ManualContactInput,
  type RecentContactContext,
  type RecentContactUsageInput,
  type RecentContactsPayload,
} from "@workspace/calendar-core";
import { useSession } from "@/lib/auth-client";
import { getActiveE2eeSession } from "@/lib/e2ee-session";
import {
  loadRecentContacts,
  saveRecentContacts,
} from "@/lib/e2ee-recent-contacts";

const RECORD_DEBOUNCE_MS = 500;
const log = createLogger("recent-contacts");

export function useRecentContacts(options?: {
  query?: string;
  excludeEmails?: string[];
  limit?: number;
}) {
  const { data: session } = useSession();
  const queryClient = useQueryClient();
  const recordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingEntriesRef = useRef<
    Array<{ entries: RecentContactUsageInput[]; context: RecentContactContext }>
  >([]);

  const unlock = getActiveE2eeSession();
  const isAvailable = Boolean(unlock);

  const recentContactsQuery = useQuery<RecentContactsPayload | null>({
    queryKey: RECENT_CONTACTS_QUERY_KEY,
    queryFn: loadRecentContacts,
    enabled: Boolean(session?.user) && isAvailable,
    staleTime: 60_000,
    retry: false,
  });

  const payload = recentContactsQuery.data ?? null;
  const suggestions = resolveRecipientSuggestions(payload, {
    query: options?.query,
    excludeEmails: options?.excludeEmails,
    limit: options?.limit,
  });

  async function mutatePayload(
    updater: (current: RecentContactsPayload) => RecentContactsPayload | null,
  ) {
    if (!unlock || getActiveE2eeSession() !== unlock) return false;

    const current = await loadRecentContacts();
    if (!current || getActiveE2eeSession() !== unlock) return false;
    const next = updater(current);
    if (!next || !(await saveRecentContacts(next))) return false;
    if (getActiveE2eeSession() !== unlock) return false;
    queryClient.setQueryData(RECENT_CONTACTS_QUERY_KEY, next);
    return true;
  }

  async function updateContact(email: string, patch: ContactDetailsPatch) {
    return mutatePayload((current) => updateContactDetails(current, email, patch));
  }

  async function removeContactByEmail(email: string) {
    return mutatePayload((current) => removeContact(current, email));
  }

  async function addContact(input: ManualContactInput) {
    return mutatePayload((current) => addManualContact(current, input));
  }

  async function flushPendingRecords() {
    const pending = pendingEntriesRef.current.splice(0);
    if (pending.length === 0) {
      return;
    }

    await mutatePayload((current) =>
      pending.reduce(
        (payload, batch) => recordRecentContactUsage(payload, batch.entries, batch.context),
        current,
      ),
    );
  }

  function recordUsage(
    entries: RecentContactUsageInput[],
    context: RecentContactContext,
  ) {
    if (!isAvailable || entries.length === 0) {
      return;
    }

    pendingEntriesRef.current.push({ entries, context });

    if (recordTimerRef.current) {
      clearTimeout(recordTimerRef.current);
    }

    recordTimerRef.current = setTimeout(() => {
      recordTimerRef.current = null;
      void flushPendingRecords().catch((error) => {
        log.warn("Failed to record recent contact usage", error);
      });
    }, RECORD_DEBOUNCE_MS);
  }

  async function refresh() {
    await recentContactsQuery.refetch();
  }

  return {
    payload,
    suggestions,
    contacts: filterContactsList(payload),
    filterContacts: filterContactsList,
    recordUsage,
    updateContact,
    removeContact: removeContactByEmail,
    addContact,
    refresh,
    isLoading: recentContactsQuery.isLoading,
    isAvailable,
  };
}
