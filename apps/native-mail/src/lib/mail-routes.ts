import type { QueryClient } from "@tanstack/react-query";
import { CALENDAR_SCHEME } from "@workspace/native-core/lib/constants";
import type {
  PushTapData,
  PushTapHandler,
} from "@workspace/native-core/lib/push-notifications";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";

export const MAIL_HOME_ROUTE = "/mail";

export function mailMessageRoute(messageId: string): string {
  return `${MAIL_HOME_ROUTE}/message/${encodeURIComponent(messageId)}`;
}

/** Leaves the reader for the screen under it, or for the mailbox when a push opened it with nothing beneath. */
export function leaveReader(router: { canGoBack: () => boolean; back: () => void; replace: (href: never) => void }): void {
  if (router.canGoBack()) router.back();
  else router.replace(MAIL_HOME_ROUTE as never);
}

/** Events live in the calendar app; its scheme follows the same dev/production split as this app. */
export function calendarEventDeepLink(
  eventId: string,
  appVariant: string | null | undefined,
): string {
  const scheme = `${CALENDAR_SCHEME}${appVariant === "development" ? "-dev" : ""}`;
  return `${scheme}://event/${encodeURIComponent(eventId)}`;
}

function pushMessageId(data: PushTapData, client?: QueryClient): string | null {
  // Stalwart IDs are canonical base32 u64 numerals with the all-ones value reserved.
  if (
    typeof data.mid !== "string" ||
    data.mid === "p333333333333" ||
    !/^(?:a|[b-z792013][a-z792013]{0,11}|[b-p][a-z792013]{12})$/.test(data.mid)
  )
    return null;
  const runtime = client?.getQueryData<{ accountId: string }>(
    QUERY_KEYS.mailRuntime(),
  );
  return runtime && runtime.accountId === data.accountId ? data.mid : null;
}

/** Only new-mail pushes open this app; event reminders belong to the calendar app. */
export const MAIL_PUSH_TAP_HANDLER: PushTapHandler = {
  route(data, client) {
    if (data.t !== "mail") return null;
    const messageId = pushMessageId(data, client);
    return messageId ? mailMessageRoute(messageId) : MAIL_HOME_ROUTE;
  },
  invalidate(queryClient: QueryClient, data: PushTapData) {
    if (data.t !== "mail") return;
    const messageId = pushMessageId(data, queryClient);
    if (messageId) {
      void queryClient.invalidateQueries({
        queryKey: QUERY_KEYS.mailMessage(messageId),
      });
    }
    void queryClient.invalidateQueries({
      queryKey: QUERY_KEYS.mailMessagesAll(),
    });
  },
};
