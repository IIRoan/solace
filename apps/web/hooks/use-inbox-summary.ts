import { useQuery } from "@tanstack/react-query";
import { useUnlockedUserId } from "@/hooks/use-unlocked-user-id";
import { mailDemoApiService } from "@/lib/mail/api-service";
import { mailQueryKeys } from "@/lib/mail/mail-query-keys";
import type { JmapEmailMessage, MailDemoConfig } from "@/lib/mail/types";

const RECENT_MESSAGES = 50;
const REFRESH_MS = 2 * 60 * 1000;

async function loadInboxSummary(userId: string, config: MailDemoConfig) {
  // Home and Calendar show this too, so the mail client is no part of their first load.
  const { ensureMailOpenPrefetch } = await import("@/lib/mail/mail-open-prefetch");
  const { client, discoveryPromise } = ensureMailOpenPrefetch({ userId, config });
  const session = await discoveryPromise;
  const mailboxes = await client.getMailboxes(session);
  const inbox = mailboxes.find((mailbox) => mailbox.role?.toLowerCase() === "inbox");
  if (!inbox) return [];
  const { messages } = await client.getMailboxMessages(session, inbox.id, { limit: RECENT_MESSAGES });
  return messages.filter((message) => !message.keywords?.["$seen"]);
}

/** Unread mail among the newest inbox messages, for views outside Mail; a mailbox that was never opened is left alone. */
export function useInboxSummary(): { unreadCount: number; newest: JmapEmailMessage | null } {
  const userId = useUnlockedUserId();
  const { data: config } = useQuery({
    queryKey: mailQueryKeys.config(),
    queryFn: () => mailDemoApiService.getConfig(),
    staleTime: 10 * 60 * 1000,
    enabled: userId !== null,
  });
  const { data: status } = useQuery({
    queryKey: mailQueryKeys.accountStatus(userId ?? "anon"),
    queryFn: () => mailDemoApiService.getAccountStatus(),
    staleTime: 60 * 1000,
    enabled: userId !== null,
  });
  const { data: unread } = useQuery({
    queryKey: mailQueryKeys.inboxSummary(userId),
    queryFn: () => {
      if (!userId || !config) throw new Error("Your mailbox is not connected.");
      return loadInboxSummary(userId, config);
    },
    enabled: userId !== null && Boolean(config) && status?.provisioned === true,
    staleTime: 30_000,
    refetchInterval: REFRESH_MS,
    refetchOnMount: "always",
    retry: false,
  });
  return { unreadCount: unread?.length ?? 0, newest: unread?.[0] ?? null };
}
