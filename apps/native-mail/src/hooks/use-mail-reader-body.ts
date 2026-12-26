import type { EmailTrackerSummary } from "@workspace/calendar-core";
import type { MailReaderAnalysis } from "@workspace/mail-reader/protocol";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import type { useMailMessageCalendar } from "./use-mail-message-calendar";
import type { useMailMessageContent } from "./use-mail-message-content";
import { useMailDisplaySettings } from "./use-mail-settings";
import { useQuotedText } from "./use-quoted-text";

const NO_TRACKERS: EmailTrackerSummary = { count: 0, hosts: [] };

/** What the open mail's body shows; the header reads its tracker count, which the reader frame reports once it has read the mail. */
export function useMailReaderBody(
  messageId: string,
  content: ReturnType<typeof useMailMessageContent>,
  calendar: ReturnType<typeof useMailMessageCalendar>,
  appearance: { flipped: boolean; analysis: MailReaderAnalysis | null; onAnalysis: (analysis: MailReaderAnalysis) => void },
) {
  const { isDark } = useTheme();
  const { settings } = useMailDisplaySettings();
  const { analysis } = appearance;
  const quoted = useQuotedText(messageId, content.htmlContent, content.plainContent, analysis?.hasQuote ?? false);
  const { isEventReminderEmail, isLinkedEventSuccess } = calendar;
  const showsReminder = isEventReminderEmail && calendar.eventReminderView !== null && isLinkedEventSuccess;
  const showsMailText =
    !content.isDecrypting && !content.decryptError && !showsReminder && !calendar.isReminderEventLoading &&
    !(isEventReminderEmail && isLinkedEventSuccess);
  const showsHtml = showsMailText && Boolean(quoted.html);

  return {
    quoted,
    isDark,
    emailAppearance: settings.emailAppearance,
    flipped: appearance.flipped,
    onAnalysis: appearance.onAnalysis,
    hasRemoteContent: analysis?.hasRemoteContent ?? false,
    trackers: showsHtml && analysis ? analysis.trackers : NO_TRACKERS,
    showsReminder,
    showsMailText,
    showsHtml,
  };
}

export type MailReaderBody = ReturnType<typeof useMailReaderBody>;
