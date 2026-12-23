import { useQuery } from "@tanstack/react-query";
import {
  buildEventReminderMailView,
  isDecryptedEventReminderContent,
  isEventNotFoundError,
  resolveTimezone,
  extractLinkedCalendarEventId,
  extractReminderLeadMinutes,
  getCalendarEventLinkSource,
  isSolaceEventReminderEmail,
  isUnwantedMail,
} from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { calendarApiService } from "@workspace/native-core/lib/api";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import type { JmapAttachment, JmapEmailMessage } from "@/lib/mail/types";
import { useE2ee } from "@workspace/native-core/providers/E2eeProvider";
import { useMailCalendarInvitation } from "./use-mail-calendar-invitation";
import { useUserTimeFormat } from "@workspace/native-core/hooks/use-user-time-format";

export function useMailMessageCalendar({
  message,
  plainContent,
  attachments,
  runtime,
  userId,
  isDecrypting,
}: {
  message: JmapEmailMessage | null;
  plainContent: string | null;
  attachments: JmapAttachment[];
  runtime: MailRuntime | undefined;
  userId: string | undefined;
  isDecrypting: boolean;
}) {
  const { isReady: isE2eeReady } = useE2ee();
  const calendarEventLinkSource = (message ? getCalendarEventLinkSource(message, plainContent) : null);
  const linkedCalendarEventId = calendarEventLinkSource ? extractLinkedCalendarEventId(calendarEventLinkSource) : null;

  const calendarInvitation = useMailCalendarInvitation({
    message,
    plaintext: plainContent,
    attachments,
    runtime,
    userId,
    enabled: Boolean(message) && !isDecrypting,
    unwanted: message ? isUnwantedMail(message, runtime?.mailboxes ?? []) : false,
  });

  const inviteMethod = calendarInvitation.mailCalendarInvite?.method;
  const isEventReminderEmail =
    !calendarInvitation.hasCalendarInvitationHint &&
    inviteMethod !== "REQUEST" &&
    inviteMethod !== "CANCEL" &&
    Boolean(
      calendarEventLinkSource &&
        isSolaceEventReminderEmail(calendarEventLinkSource),
    );

  const {
    data: linkedEvent,
    isLoading: isLinkedEventLoading,
    isFetching: isLinkedEventFetching,
    isError: isLinkedEventError,
    isSuccess: isLinkedEventSuccess,
    error: linkedEventError,
  } = useQuery({
    queryKey: QUERY_KEYS.eventDetail(linkedCalendarEventId ?? ""),
    enabled:
      Boolean(linkedCalendarEventId) && isEventReminderEmail && isE2eeReady,
    // Non-null: enabled only when linkedCalendarEventId is set.
    queryFn: () => calendarApiService.getEvent(linkedCalendarEventId!),
    retry: (failureCount, error) =>
      failureCount < 1 && !isEventNotFoundError(error),
  });
  const isLinkedEventDeleted = isEventNotFoundError(linkedEventError);
  const { data: userSettings } = useQuery({
    queryKey: QUERY_KEYS.settings(),
    queryFn: () => calendarApiService.getUserSettings(),
    staleTime: 5 * 60_000,
  });
  const timeFormat = useUserTimeFormat();
  const eventReminderView =
    linkedEvent && isDecryptedEventReminderContent(linkedEvent)
      ? buildEventReminderMailView({
          event: linkedEvent,
          minutesBefore: calendarEventLinkSource
            ? extractReminderLeadMinutes(calendarEventLinkSource)
            : null,
          timezone: userSettings?.timezone,
          timeFormat,
        })
      : null;
  const isReminderEventLoading =
    isEventReminderEmail &&
    (!isE2eeReady || isLinkedEventLoading || isLinkedEventFetching);

  return {
    calendarInvitation,
    showsCalendarSection: inviteMethod === "REQUEST" || inviteMethod === "CANCEL",
    timezone: resolveTimezone(userSettings?.timezone),
    timeFormat,
    isEventReminderEmail,
    linkedCalendarEventId,
    eventReminderView,
    isReminderEventLoading,
    isLinkedEventSuccess,
    isLinkedEventDeleted,
    linkedEventError:
      isLinkedEventError && !isLinkedEventDeleted ? linkedEventError : null,
    userSettings,
  };
}
