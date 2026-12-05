import { getMailReadLimitNotice } from "@workspace/calendar-core/mail-mime-limits";
import { useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  useColorScheme,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import {
  getErrorMessage,
  resolveMailContentIsDark,
  resolveReaderRemoteContent,
  type SimpleLoginActionMode,
} from "@workspace/calendar-core";
import { analyzeEmailHtml } from "@workspace/calendar-core/mail-html";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import type { useMailMessageContent } from "../../hooks/use-mail-message-content";
import type { useMailMessageCalendar } from "../../hooks/use-mail-message-calendar";
import { HtmlEmailView } from "./HtmlEmailView";
import { MailTrackerRow } from "./MailTrackerRow";
import { EventReminderSection } from "./EventReminderSection";
import { CalendarInviteSection } from "./CalendarInviteSection";
import { MailPage, MailPageActions, MailPageButton } from "./MailPage";
import { READER_BLOCK_PADDING, readerBlockColor } from "./mail-reader-layout";
import { MailSimpleLoginSection } from "./MailSimpleLoginSection";
import { EventReminderMessageBody } from "./EventReminderMessageBody";
import { EventReminderMessageBodyLoading } from "./EventReminderMessageBodyLoading";
import { MessageDecryptingSkeleton } from "./MessageDecryptingLoader";
import {
  MAIL_LAYOUT,
  useMailSkin,
  type MailSkin,
} from "@workspace/native-core/components/mail/mail-ui";
import type { JmapEmailMessage, JmapIdentity } from "../../lib/mail/types";
import { useMailDisplaySettings } from "../../hooks/use-mail-settings";
import { useMailLinkPress } from "../../hooks/use-mail-link-press";
import { useQuotedText } from "../../hooks/use-quoted-text";

type MailMessageBodyProps = {
  messageId: string;
  content: ReturnType<typeof useMailMessageContent>;
  calendar: ReturnType<typeof useMailMessageCalendar>;
  onOpenEvent: (eventId: string) => void;
  showOriginalLook: boolean;
  identities: JmapIdentity[];
  simpleLoginPending: boolean;
  onSimpleLoginAction: (message: JmapEmailMessage, mode: SimpleLoginActionMode) => void;
};

export function MailMessageBody({
  messageId,
  content,
  calendar,
  onOpenEvent,
  showOriginalLook,
  identities,
  simpleLoginPending,
  onSimpleLoginAction,
}: MailMessageBodyProps) {
  const { theme } = useTheme();
  const { toast } = useToast();
  const isDark = useColorScheme() === "dark";
  const skin = useMailSkin();
  const styles = createStyles(theme, skin, isDark);
  const {
    calendarInvitation,
    eventReminderView,
    isEventReminderEmail,
    isLinkedEventDeleted,
    isLinkedEventSuccess,
    isReminderEventLoading,
    linkedCalendarEventId,
    linkedEventError,
  } = calendar;
  const { decryptError, htmlContent, plainContent } = content;
  const { settings: displaySettings, addTrustedSender } = useMailDisplaySettings();
  const onLinkPress = useMailLinkPress();
  const [loadedMessageId, setLoadedMessageId] = useState<string | null>(null);
  const quoted = useQuotedText(messageId, htmlContent, plainContent);
  const senderEmail = content.message?.from?.[0]?.email ?? null;
  const emailIsDark = isDark && resolveMailContentIsDark(displaySettings) && !showOriginalLook;
  const { hasRemoteContent, trackers } = analyzeEmailHtml({
    html: quoted.html ?? "",
    isDark: emailIsDark,
    blockTrackingPixels: displaySettings.blockTrackingPixels,
  });
  const remoteContent = resolveReaderRemoteContent({
    settings: displaySettings,
    hasRemoteContent,
    senderEmail,
    loadedForMessage: loadedMessageId === messageId,
  });
  const invite = calendar.showsCalendarSection ? calendarInvitation.mailCalendarInvite : null;
  const { message } = content;
  const showOutcome = (action: Promise<{ ok: true; message: string } | { ok: false; error: string }>, failure: string) => {
    action
      .then((result) => (result.ok ? toast(result.message, "success") : toast(result.error, "error")))
      .catch(() => toast(failure, "error"));
  };
  const showsReminder = isEventReminderEmail && eventReminderView !== null && isLinkedEventSuccess;
  const showsMailText =
    !content.isDecrypting && !decryptError && !showsReminder && !isReminderEventLoading &&
    !(isEventReminderEmail && isLinkedEventSuccess);
  const showsHtml = showsMailText && Boolean(quoted.html);

  return (
    <>
      {showsHtml ? <MailTrackerRow trackers={trackers} /> : null}
      {showsHtml && remoteContent.prompt ? (
        <RemoteContentPrompt
          styles={styles}
          canLoadOnce={remoteContent.prompt.canLoadOnce}
          canTrustSender={remoteContent.prompt.canTrustSender}
          onLoadOnce={() => setLoadedMessageId(messageId)}
          onTrustSender={() => {
            if (!senderEmail) return;
            addTrustedSender(senderEmail);
            setLoadedMessageId(messageId);
          }}
        />
      ) : null}
      <MailPage>
        {invite ? (
          <CalendarInviteSection
            invite={invite}
            invitation={calendarInvitation}
            timezone={calendar.timezone}
            timeFormat={calendar.timeFormat}
            onRespond={(status) =>
              showOutcome(calendarInvitation.handleInvitationResponse(status), "Couldn't send your RSVP.")
            }
            onRemove={() => showOutcome(calendarInvitation.handleCancelRemove(), "Couldn't remove the event.")}
            onOpenEvent={onOpenEvent}
          />
        ) : null}
        {message ? (
          <MailSimpleLoginSection
            message={message}
            identities={identities}
            pending={simpleLoginPending}
            onRun={onSimpleLoginAction}
          />
        ) : null}
        {isEventReminderEmail && linkedCalendarEventId && !showsReminder ? (
          <EventReminderSection
            loading={isReminderEventLoading}
            deleted={isLinkedEventDeleted}
            error={linkedEventError ? getErrorMessage(linkedEventError, "Unable to load linked event details.") : null}
            reminder={eventReminderView}
            onOpenEvent={() => onOpenEvent(linkedCalendarEventId)}
          />
        ) : null}

        {content.isDecrypting ? (
          <MessageDecryptingSkeleton />
        ) : decryptError ? (
          <DecryptError
            theme={theme}
            styles={styles}
            error={getMailReadLimitNotice(decryptError) ?? getErrorMessage(decryptError, "Decryption failed")}
            onRetry={() => content.refetchDecrypt()}
          />
        ) : showsReminder && eventReminderView ? (
          <EventReminderMessageBody
            reminder={eventReminderView}
            onOpenEvent={() => onOpenEvent(eventReminderView.eventId)}
          />
        ) : isReminderEventLoading ? (
          <EventReminderMessageBodyLoading />
        ) : isEventReminderEmail && isLinkedEventSuccess ? (
          <View style={styles.bodyPadding}>
            <Text style={styles.mutedText}>Event details couldn&apos;t be decrypted on this device.</Text>
          </View>
        ) : quoted.html ? (
          <HtmlEmailView
            key={messageId}
            html={quoted.html}
            isDark={emailIsDark}
            appIsDark={isDark}
            theme={theme}
            blockRemoteImages={remoteContent.blockRemoteImages}
            blockTrackingPixels={displaySettings.blockTrackingPixels}
            onLinkPress={onLinkPress}
          />
        ) : (
          <View style={styles.bodyPadding}>
            {quoted.text ? (
              <Text testID="mail-message-text" style={styles.bodyText}>
                {quoted.text}
              </Text>
            ) : (
              <Text style={styles.mutedText}>This message has no content.</Text>
            )}
          </View>
        )}
        {showsMailText && quoted.hasQuote ? (
          <QuoteToggle styles={styles} shown={quoted.shown} onToggle={quoted.toggle} />
        ) : null}
      </MailPage>
    </>
  );
}

function QuoteToggle({
  styles,
  shown,
  onToggle,
}: {
  styles: ReturnType<typeof createStyles>;
  shown: boolean;
  onToggle: () => void;
}) {
  const skin = useMailSkin();
  const label = shown ? "Hide quoted text" : "Show quoted text";
  return (
    <Pressable
      testID="mail-quote-toggle"
      onPress={onToggle}
      style={({ pressed }) => [styles.quoteToggle, pressed && styles.quoteTogglePressed]}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: shown }}
    >
      <Feather name="more-horizontal" size={16} color={skin.textSecondary} />
      <Text style={styles.quoteToggleText}>{label}</Text>
    </Pressable>
  );
}

function DecryptError({
  theme,
  styles,
  error,
  onRetry,
}: {
  theme: ThemeTokens;
  styles: ReturnType<typeof createStyles>;
  error: string;
  onRetry: () => void;
}) {
  return (
    <View style={styles.error}>
      <Feather
        name="alert-triangle"
        size={24}
        color={theme.colors.destructive}
      />
      <Text style={styles.errorTitle}>Could not decrypt message</Text>
      <Text style={styles.mutedText}>{error}</Text>
      <MailPageButton label="Retry" onPress={onRetry} />
    </View>
  );
}

function RemoteContentPrompt({
  styles,
  canLoadOnce,
  canTrustSender,
  onLoadOnce,
  onTrustSender,
}: {
  styles: ReturnType<typeof createStyles>;
  canLoadOnce: boolean;
  canTrustSender: boolean;
  onLoadOnce: () => void;
  onTrustSender: () => void;
}) {
  const skin = useMailSkin();
  return (
    <View style={styles.prompt}>
      <View style={styles.promptMessage}>
        <Feather name="lock" size={14} color={skin.textSecondary} />
        <Text style={styles.promptText}>Remote images are blocked.</Text>
      </View>
      {canLoadOnce || canTrustSender ? (
        <MailPageActions>
          {canLoadOnce ? (
            <MailPageButton
              icon="image"
              label="Load images"
              accessibilityLabel="Load images for this message"
              onPress={onLoadOnce}
            />
          ) : null}
          {canTrustSender ? (
            <MailPageButton
              icon="shield"
              label="Trust sender"
              accessibilityLabel="Always load images from this sender"
              onPress={onTrustSender}
            />
          ) : null}
        </MailPageActions>
      ) : null}
    </View>
  );
}

function createStyles(theme: ThemeTokens, skin: MailSkin, isDark: boolean) {
  const view = {
    bodyPadding: {
      padding: READER_BLOCK_PADDING,
    },
    quoteToggle: {
      alignSelf: "flex-start" as const,
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: theme.spacing["2"],
      minHeight: MAIL_LAYOUT.hitSize,
      marginTop: -theme.spacing["3"],
      marginBottom: theme.spacing["2"],
      paddingHorizontal: READER_BLOCK_PADDING,
    },
    quoteTogglePressed: {
      opacity: 0.6,
    },
    error: {
      alignItems: "center" as const,
      gap: theme.spacing["3"],
      padding: READER_BLOCK_PADDING,
    },
    prompt: {
      gap: theme.spacing["3"],
      padding: READER_BLOCK_PADDING,
      borderRadius: MAIL_LAYOUT.rowRadius,
      backgroundColor: readerBlockColor(theme, isDark),
    },
    promptMessage: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: theme.spacing["2"],
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    bodyText: skin.body,
    mutedText: {
      textAlign: "center" as const,
      fontSize: theme.typography.fontSize.sm.size,
      lineHeight: theme.typography.fontSize.sm.lineHeight,
      color: theme.colors.mutedForeground,
    },
    quoteToggleText: {
      fontSize: 14.5,
      lineHeight: 20,
      fontWeight: "500" as TextStyle["fontWeight"],
      color: skin.textSecondary,
    },
    errorTitle: {
      fontSize: theme.typography.fontSize.base.size,
      fontWeight: theme.typography.fontWeight
        .semibold as TextStyle["fontWeight"],
      color: theme.colors.destructive,
    },
    promptText: {
      flex: 1,
      fontSize: 14.5,
      lineHeight: 21,
      color: skin.textSecondary,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
