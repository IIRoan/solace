import { useColorScheme } from "react-native";
import { resolveMailContentIsDark, type EmailTrackerSummary } from "@workspace/calendar-core";
import { analyzeEmailHtml } from "@workspace/calendar-core/mail-html";
import type { useMailMessageCalendar } from "./use-mail-message-calendar";
import type { useMailMessageContent } from "./use-mail-message-content";
import { useMailDisplaySettings } from "./use-mail-settings";
import { useQuotedText } from "./use-quoted-text";

const NO_TRACKERS: EmailTrackerSummary = { count: 0, hosts: [] };

/** What the open mail's body shows; the header reads its tracker count. */
export function useMailReaderBody(
  messageId: string,
  content: ReturnType<typeof useMailMessageContent>,
  calendar: ReturnType<typeof useMailMessageCalendar>,
  showOriginalLook: boolean,
) {
  const isDark = useColorScheme() === "dark";
  const { settings } = useMailDisplaySettings();
  const quoted = useQuotedText(messageId, content.htmlContent, content.plainContent);
  const emailIsDark = isDark && resolveMailContentIsDark(settings) && !showOriginalLook;
  const { hasRemoteContent, trackers } = analyzeEmailHtml({
    html: quoted.html ?? "",
    isDark: emailIsDark,
    blockTrackingPixels: settings.blockTrackingPixels,
  });
  const { isEventReminderEmail, isLinkedEventSuccess } = calendar;
  const showsReminder = isEventReminderEmail && calendar.eventReminderView !== null && isLinkedEventSuccess;
  const showsMailText =
    !content.isDecrypting && !content.decryptError && !showsReminder && !calendar.isReminderEventLoading &&
    !(isEventReminderEmail && isLinkedEventSuccess);
  const showsHtml = showsMailText && Boolean(quoted.html);

  return {
    quoted,
    isDark,
    emailIsDark,
    hasRemoteContent,
    trackers: showsHtml ? trackers : NO_TRACKERS,
    showsReminder,
    showsMailText,
    showsHtml,
  };
}

export type MailReaderBody = ReturnType<typeof useMailReaderBody>;
