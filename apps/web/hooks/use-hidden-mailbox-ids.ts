import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  parseHiddenMailboxIds,
  serializeHiddenMailboxIds,
  toggleHiddenMailboxId,
} from "@workspace/calendar-core";
import { mailQueryKeys } from "@/lib/mail/mail-query-keys";
import {
  HIDDEN_MAILBOX_IDS_STORAGE_KEY,
  LEGACY_HIDDEN_MAILBOX_IDS_STORAGE_KEY,
} from "@/lib/mail/mail-settings-storage";

const EMPTY_IDS: string[] = [];

function loadHiddenMailboxIds(): string[] {
  try {
    const legacy = localStorage.getItem(LEGACY_HIDDEN_MAILBOX_IDS_STORAGE_KEY);
    if (legacy && !localStorage.getItem(HIDDEN_MAILBOX_IDS_STORAGE_KEY)) {
      localStorage.setItem(HIDDEN_MAILBOX_IDS_STORAGE_KEY, legacy);
    }
    localStorage.removeItem(LEGACY_HIDDEN_MAILBOX_IDS_STORAGE_KEY);
    return parseHiddenMailboxIds(localStorage.getItem(HIDDEN_MAILBOX_IDS_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function useHiddenMailboxIds() {
  const queryClient = useQueryClient();
  const { data: hiddenIds = EMPTY_IDS } = useQuery({
    queryKey: mailQueryKeys.hiddenMailboxIds(),
    queryFn: loadHiddenMailboxIds,
    staleTime: Infinity,
  });

  const toggleHidden = (mailboxId: string) => {
    const next = toggleHiddenMailboxId(hiddenIds, mailboxId);
    queryClient.setQueryData(mailQueryKeys.hiddenMailboxIds(), next);
    try {
      localStorage.setItem(HIDDEN_MAILBOX_IDS_STORAGE_KEY, serializeHiddenMailboxIds(next));
    } catch {
      // Private mode / quota: keep the in-memory preference for this session.
    }
  };

  return { hiddenIds, toggleHidden };
}
