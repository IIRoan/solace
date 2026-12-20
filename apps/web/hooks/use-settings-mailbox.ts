"use client";

import { useQuery } from "@tanstack/react-query";
import { useUnlockedUserId } from "@/hooks/use-unlocked-user-id";
import { mailDemoApiService } from "@/lib/mail/api-service";
import { getUnlockedMailClient } from "@/lib/mail/mail-open-prefetch";
import { mailQueryKeys } from "@/lib/mail/mail-query-keys";

export function useSettingsMailbox(autoReply: boolean) {
  const userId = useUnlockedUserId();
  const { data, isLoading } = useQuery({
    queryKey: mailQueryKeys.settingsMailbox(userId, autoReply),
    enabled: Boolean(userId),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      if (!userId || !(await mailDemoApiService.getAccountStatus()).provisioned) return null;
      const connection = await getUnlockedMailClient(userId);
      if (autoReply) return { connection };
      const identities = await connection.client.getIdentities(connection.session);
      return { identities: identities.map(({ id, email }) => ({ id, email })) };
    },
  });
  return { data, userId, isLoading };
}
