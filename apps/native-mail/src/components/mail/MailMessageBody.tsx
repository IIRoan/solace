import { getMailReadLimitNotice } from "@workspace/calendar-core/mail-mime-limits";
import { useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import {
  getErrorMessage,
  getInvitationAnswerNotice,
  mailErrorMessage,
  resolveReaderRemoteContent,
  splitTextLinks,
  type SimpleLoginActionMode,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import type { useMailMessageContent } from "@/hooks/use-mail-message-content";
import type { useMailMessageCalendar } from "@/hooks/use-mail-message-calendar";
import { HtmlEmailView } from "./HtmlEmailView";
import { EventReminderSection } from "./EventReminderSection";
import { CalendarInviteSection } from "./CalendarInviteSection";
import { MailPage, MailPageActions, MailPageButton } from "./MailPage";
import { READER_BLOCK_PADDING, readerSectionColor } from "./mail-reader-layout";
import { MailSimpleLoginSection } from "./MailSimpleLoginSection";
import { EventReminderMessageBody } from "./EventReminderMessageBody";
import { EventReminderMessageBodyLoading } from "./EventReminderMessageBodyLoading";
import { MailBodyLoader } from "./MailBodyLoader";
import {
  MAIL_LAYOUT,
  useMailSkin,
  type MailSkin,
} from "@workspace/native-core/components/mail/mail-ui";
import type { JmapEmailMessage, JmapIdentity } from "@/lib/mail/types";
import { useMailDisplaySettings } from "@/hooks/use-mail-settings";
import { useMailLinkPress } from "@/hooks/use-mail-link-press";
import type { MailReaderBody } from "@/hooks/use-mail-reader-body";

const QUOTE_DOTS_HEIGHT = 22;

type MailMessageBodyProps = {
  messageId: string;
  content: ReturnType<typeof useMailMessageContent>;
  calendar: ReturnType<typeof useMailMessageCalendar>;
  body: MailReaderBody;
  onOpenEvent: (eventId: string) => void;
  accountEmail: string | undefined;
  identities: JmapIdentity[];
  simpleLoginPending: boolean;
  onSimpleLoginAction: (message: JmapEmailMessage, mode: SimpleLoginActionMode) => void;
};

export function MailMessageBody({
  messageId,
  content,
  calendar,
  body,
  onOpenEvent,
  accountEmail,
  identities,
  simpleLoginPending,
  onSimpleLoginAction,
}: MailMessageBodyProps) {
  const { theme } = useTheme();
  const { toast } = useToast();
  const skin = useMailSkin();
  const styles = createStyles(theme, skin);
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
  const { decryptError } = content;
  const { quoted, showsReminder, showsMailText, showsHtml } = body;
  const { settings: displaySettings, addTrustedSender } = useMailDisplaySettings();
  const onLinkPress = useMailLinkPress();
  const [loadedMessageId, setLoadedMessageId] = useState<string | null>(null);
  const [openedAt] = useState(Date.now);
  const loader = <MailBodyLoader openedAt={openedAt} encrypted={content.encryption !== "plain"} />;
  const senderEmail = content.message?.from?.[0]?.email ?? null;
  const remoteContent = resolveReaderRemoteContent({
    settings: displaySettings,
    hasRemoteContent: body.hasRemoteContent,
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

  return (
    <>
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
            senderNotice={getInvitationAnswerNotice(accountEmail, identities, message)}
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
          loader
        ) : decryptError ? (
          <DecryptError
            theme={theme}
            styles={styles}
            error={getMailReadLimitNotice(decryptError) ?? mailErrorMessage(decryptError, "Decryption failed")}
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
          <Text style={styles.mutedText}>Event details couldn&apos;t be decrypted on this device.</Text>
        ) : quoted.html ? (
          <HtmlEmailView
            messageId={messageId}
            html={quoted.html}
            appIsDark={body.isDark}
            emailAppearance={body.emailAppearance}
            flipped={body.flipped}
            quotesShown={quoted.shown}
            onAnalysis={body.onAnalysis}
            theme={theme}
            blockRemoteImages={remoteContent.blockRemoteImages}
            blockTrackingPixels={displaySettings.blockTrackingPixels}
            onLinkPress={onLinkPress}
            loader={loader}
            style={styles.fullWidth}
          />
        ) : quoted.text ? (
          <Text testID="mail-message-text" style={styles.bodyText} selectable>
            {splitTextLinks(quoted.text).map(({ text, start, href }) =>
              href ? (
                <Text
                  key={start}
                  style={styles.link}
                  accessibilityRole="link"
                  onPress={() => onLinkPress({ href, text })}
                >
                  {text}
                </Text>
              ) : (
                text
              ),
            )}
          </Text>
        ) : (
          <Text style={styles.mutedText}>This message has no content.</Text>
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
  return (
    <Pressable
      testID="mail-quote-toggle"
      onPress={onToggle}
      hitSlop={(MAIL_LAYOUT.hitSize - QUOTE_DOTS_HEIGHT) / 2}
      style={({ pressed }) => [styles.quoteToggle, pressed && styles.quoteTogglePressed]}
      accessibilityRole="button"
      accessibilityLabel={shown ? "Hide quoted text" : "Show quoted text"}
      accessibilityState={{ expanded: shown }}
    >
      <Feather name="more-horizontal" size={16} color={skin.textSecondary} />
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

function createStyles(theme: ThemeTokens, skin: MailSkin) {
  const view = {
    fullWidth: {
      marginHorizontal: -READER_BLOCK_PADDING,
    },
    quoteToggle: {
      alignSelf: "flex-start" as const,
      width: 38,
      height: QUOTE_DOTS_HEIGHT,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      borderRadius: 7,
      backgroundColor: theme.colors.muted,
    },
    quoteTogglePressed: {
      opacity: 0.6,
    },
    error: {
      alignItems: "center" as const,
      gap: theme.spacing["3"],
      paddingVertical: READER_BLOCK_PADDING,
    },
    prompt: {
      gap: theme.spacing["3"],
      padding: READER_BLOCK_PADDING,
      borderRadius: MAIL_LAYOUT.rowRadius,
      backgroundColor: readerSectionColor(theme),
    },
    promptMessage: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: theme.spacing["2"],
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    bodyText: skin.body,
    link: {
      color: skin.accent,
      textDecorationLine: "underline" as const,
    },
    mutedText: {
      textAlign: "center" as const,
      fontSize: theme.typography.fontSize.sm.size,
      lineHeight: theme.typography.fontSize.sm.lineHeight,
      color: theme.colors.mutedForeground,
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
