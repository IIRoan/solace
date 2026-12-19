import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import {
  loadHiddenMailboxIds,
  saveHiddenMailboxIds,
} from "@/lib/mail/hidden-mailboxes-store";
import { toggleHiddenMailboxId } from "@workspace/calendar-core";

export function useHiddenMailboxIds() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: QUERY_KEYS.hiddenMailboxIds(),
    queryFn: loadHiddenMailboxIds,
    staleTime: Infinity,
  });

  const persist = useMutation({
    mutationFn: saveHiddenMailboxIds,
    onSuccess: (_result, ids) => {
      queryClient.setQueryData(QUERY_KEYS.hiddenMailboxIds(), ids);
    },
  });

  const hiddenIds = query.data ?? [];

  const toggleHidden = async (mailboxId: string) => {
    await persist.mutateAsync(toggleHiddenMailboxId(hiddenIds, mailboxId));
  };

  return {
    hiddenIds,
    isLoading: query.isLoading,
    persistHiddenIds: persist.mutateAsync,
    toggleHidden,
  };
}
