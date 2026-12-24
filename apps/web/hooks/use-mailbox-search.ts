"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePrivateTitleIndex } from "@/hooks/use-private-title-index";
import type { useMailMoves } from "@/hooks/use-mail-moves";
import { mailQueryKeys } from "@/lib/mail/mail-query-keys";
import { searchMailbox } from "@/lib/mail/mailbox-search";

export function useMailboxSearch(
  input: Parameters<typeof searchMailbox>[0] | null,
  readSettled: ReturnType<typeof useMailMoves>["readSettled"],
) {
  const queryClient = useQueryClient();
  // Mail keeps the on-device index fresh in the background, and an open search reads it again once it is rebuilt.
  usePrivateTitleIndex({
    onIndexed: () => queryClient.invalidateQueries({ queryKey: mailQueryKeys.inlineSearches() }),
  });
  return useQuery({
    queryKey: mailQueryKeys.inlineSearchWithFilters(
      input?.mailboxId ?? null,
      input?.text ?? "",
      input?.filters ?? { conditions: [] },
    ),
    queryFn: async () => {
      const found = input && (await readSettled(() => searchMailbox(input)));
      if (!found) throw new Error("Your mailbox is not connected.");
      return found;
    },
    enabled: input !== null,
    staleTime: 10_000,
  });
}
