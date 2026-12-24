"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useUnlockedUserId } from "@/hooks/use-unlocked-user-id";
import { mailDemoApiService } from "@/lib/mail/api-service";
import { getUnlockedMailClient } from "@/lib/mail/mail-open-prefetch";
import { mailQueryKeys, type SettingsMailboxNeed } from "@/lib/mail/mail-query-keys";

export function useSettingsMailbox(need: SettingsMailboxNeed, preview: boolean) {
  // Avoid starting discovery for every Mail page crossed with the arrow keys.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!preview) return;
    const timeout = window.setTimeout(() => setSettled(true), 200);
    return () => window.clearTimeout(timeout);
  }, [preview]);
  const waiting = preview && !settled;
  const userId = useUnlockedUserId();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: mailQueryKeys.settingsMailbox(userId, need),
    enabled: Boolean(userId) && !waiting,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      if (!userId || !(await mailDemoApiService.getAccountStatus()).provisioned) return null;
      const connection = await getUnlockedMailClient(userId);
      if (need === "connection") return { connection };
      const identities = await connection.client.getIdentities(connection.session);
      return { identities: identities.map(({ id, email }) => ({ id, email })) };
    },
  });
  return { data, userId, isLoading: waiting || isLoading, isError, refetch };
}
