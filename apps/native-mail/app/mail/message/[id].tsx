import { reviewMailSenderKey } from "../../../src/lib/mail/mail-trust";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  StyleSheet,
  Text,
  useColorScheme,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppScreen } from "@workspace/native-core/components/layout/AppScreen";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import {
  getErrorMessage,
  isCurrentUserMailAddress,
  isAutomatedMailAddress,
  resolveMailContentIsDark,
  isCalendarAttachmentMeta,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import {
  useToast,
  useToastBottomOffset,
} from "@workspace/native-core/providers/ToastProvider";
import { isDraftMessage } from "../../../src/lib/mail/mail-helpers";
import { previousReaderMessageId } from "../../../src/lib/mail/reader-order";
import { replyTargetName } from "../../../src/lib/mail/reader-recipients";
import {
  openCachedAttachment,
  shareCachedAttachment,
} from "../../../src/lib/mail/attachment-cache";
import { MailZoomScrollView } from "../../../src/components/mail/MailZoomScrollView";
import { CenteredLoader } from "@workspace/native-core/components/ui/loading";
import { AttachmentPreviewModal } from "../../../src/components/mail/AttachmentPreviewModal";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { useMailCompose } from "../../../src/providers/MailComposeProvider";
import { useMailSelection } from "../../../src/providers/MailSelectionProvider";
import { MAIL_HOME_ROUTE } from "../../../src/lib/mail-routes";
import { MailReaderToolbar } from "../../../src/components/mail/MailReaderToolbar";
import { MAIL_READER_BAR_TOAST_OFFSET } from "../../../src/components/mail/mail-bottom-action-bar-layout";
import { MailAttachmentCards } from "../../../src/components/mail/MailAttachmentCards";
import { MailReaderHeader } from "../../../src/components/mail/MailReaderHeader";
import { MailMessageHeader } from "../../../src/components/mail/MailMessageHeader";
import { MailThreadHeader } from "../../../src/components/mail/MailThreadHeader";
import { MailThreadStack } from "../../../src/components/mail/MailThreadStack";
import { MailMessageBody } from "../../../src/components/mail/MailMessageBody";
import { openCalendarEvent } from "../../../src/lib/open-calendar-event";
import { MailMessageActionsSheet } from "../../../src/components/mail/MailMessageActionsSheet";
import { useRecentContacts } from "@workspace/native-core/hooks/use-recent-contacts";
import { useMailMessageContent } from "../../../src/hooks/use-mail-message-content";
import { useMailMessageCalendar } from "../../../src/hooks/use-mail-message-calendar";
import { useUserTimeFormat } from "@workspace/native-core/hooks/use-user-time-format";
import { useMailMessageActions } from "../../../src/hooks/use-mail-message-actions";
import { useMailDisplaySettings } from "../../../src/hooks/use-mail-settings";
import {
  useLabels,
  getAllMessageLabels,
} from "../../../src/lib/mail/use-labels";

/** Canvas left between the status bar and the sheet. */
const SHEET_TOP_GAP = 4;

export default function MailMessageScreen() {
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const isDark = useColorScheme() === "dark";
  const { replace, back, canGoBack, setParams } = useRouter();
  const { openCompose } = useMailCompose();
  const { readerOrder } = useMailSelection();
  const styles = createStyles(theme);
  const { toast } = useToast();
  const { user } = useAuth();
  const { id } = useLocalSearchParams<{ id: string }>();
  const messageId = typeof id === "string" ? id : "";

  const content = useMailMessageContent(messageId);
  const { runtime, message } = content;
  useToastBottomOffset(message ? MAIL_READER_BAR_TOAST_OFFSET : 0);
  const { labels, createLabel, deleteLabel, refreshLabels } = useLabels({
    runtime,
    enabled: Boolean(runtime),
  });
  const calendar = useMailMessageCalendar({
    message,
    plainContent: content.plainContent,
    attachments: content.displayAttachments,
    runtime,
    userId: user?.id,
    isDecrypting: content.isDecrypting,
  });
  const actions = useMailMessageActions({ messageId, message, runtime });
  const { settings: displaySettings } = useMailDisplaySettings();
  // Per-message override: never written back to the saved appearance setting.
  const [originalLookMessageId, setOriginalLookMessageId] = useState<
    string | null
  >(null);
  const showOriginalLook = originalLookMessageId === messageId;
  // Unfolding belongs to one thread and survives opening another of its messages.
  const [unfoldedThreadKey, setUnfoldedThreadKey] = useState<string | null>(
    null,
  );
  const threadKey = message?.threadId ?? messageId;
  const canShowOriginalLook =
    isDark && resolveMailContentIsDark(displaySettings);
  const { recordUsage } = useRecentContacts();
  const recordedContactMessageRef = useRef<string | null>(null);

  useEffect(() => {
    const sender = message?.from?.[0];
    const accountEmail = runtime?.session?.username;
    if (!message || !sender?.email || !accountEmail) {
      return;
    }
    if (
      isCurrentUserMailAddress(sender.email, accountEmail) ||
      isAutomatedMailAddress(sender.email)
    ) {
      return;
    }

    const recordKey = `${message.id}:${sender.email}`;
    if (recordedContactMessageRef.current === recordKey) {
      return;
    }
    recordedContactMessageRef.current = recordKey;
    recordUsage(
      [{ email: sender.email, displayName: sender.name ?? undefined }],
      "mail",
    );
  }, [message, recordUsage, runtime?.session?.username]);

  const openedDraftRef = useRef<string | null>(null);
  useEffect(() => {
    if (!message || !runtime) return;
    if (openedDraftRef.current === message.id) return;
    if (isDraftMessage(message, null, runtime.mailboxes)) {
      openedDraftRef.current = message.id;
      openCompose({ mode: "draft", messageId: message.id });
      if (canGoBack()) {
        back();
      } else {
        replace(MAIL_HOME_ROUTE as never);
      }
    }
  }, [back, canGoBack, message, openCompose, replace, runtime]);

  const closeReader = () => {
    if (canGoBack()) back();
    else replace(MAIL_HOME_ROUTE as never);
  };

  // Decrypting unlocks the vault, so refresh label names/colors from its backup.
  useEffect(() => {
    if (content.isDecryptSuccess) {
      refreshLabels();
    }
  }, [content.isDecryptSuccess, refreshLabels]);

  const { preview } = actions;
  const { userSettings } = calendar;
  const timeFormat = useUserTimeFormat();
  const accountEmail =
    user?.email?.trim().toLowerCase() ??
    runtime?.session.username?.trim().toLowerCase() ??
    undefined;
  const newestThreadMessage =
    content.threadMessages[content.threadMessages.length - 1];
  const threadSubject =
    newestThreadMessage?.subject?.trim() ||
    message?.subject?.trim() ||
    "(no subject)";
  const previousId = previousReaderMessageId(
    readerOrder,
    messageId,
    content.threadMessages,
  );
  const openEvent = (eventId: string) => {
    void openCalendarEvent(eventId).then(
      (opened) => {
        if (!opened)
          toast("Install Solace Calendar to open this event", "error");
      },
      () => toast("Could not open this event.", "error"),
    );
  };

  return (
    <AppScreen edges={[]}>
      <View style={[styles.sheet, { marginTop: insets.top + SHEET_TOP_GAP }]}>
        <MailReaderHeader
          onClose={closeReader}
          onPrevious={
            previousId ? () => setParams({ id: previousId }) : undefined
          }
          message={
            message
              ? {
                  isFlagged: actions.isFlagged,
                  starDisabled: actions.isStarPending,
                  onToggleStar: actions.handleToggleStar,
                  moreDisabled: actions.isActionBusy,
                  onMore: () => actions.setActiveSheetView("menu"),
                }
              : null
          }
        />
        <MailReaderState content={content}>
          {message && (
            <View style={styles.messageBody}>
              {/* Keyed so opening another message of the thread starts at the top. */}
              <MailZoomScrollView
                key={messageId}
                style={styles.messageScroll}
                contentContainerStyle={styles.body}
              >
                <View style={styles.thread}>
                  <MailThreadHeader
                    subject={threadSubject}
                    messages={content.threadMessages}
                    accountEmail={accountEmail}
                    timezone={userSettings?.timezone ?? undefined}
                    labels={getAllMessageLabels(message, labels)}
                    encryption={content.encryption}
                    encryptedAtRest={Boolean(runtime?.encryptedAtRest)}
                    signatureVerificationState={
                      content.decryptResult?.signatureVerificationState
                    }
                    senderKeyTrustState={content.decryptResult?.senderKeyTrustState}
                    onReviewSenderKey={() => {
                      const email = message.from?.[0]?.email;
                      if (!runtime || !email) return;
                      void reviewMailSenderKey(runtime, email).then(
                        () =>
                          toast(
                            "Reopen this message to check its sender key again.",
                            "success",
                          ),
                        () =>
                          toast(
                            "The sender key could not be reviewed. Saved keys were kept.",
                            "error",
                          ),
                      );
                    }}
                    readState={content.readState}
                    messageContext={content.messageContext}
                    attachments={content.threadAttachments}
                    downloadingBlobId={actions.downloadingBlobId}
                    onOpenAttachment={actions.handleOpenAttachment}
                  />

                  <MailThreadStack
                    messages={content.threadMessages}
                    activeMessageId={messageId}
                    accountEmail={accountEmail}
                    previews={content.conversationPreviews}
                    loading={content.isConversationLoading}
                    showAll={unfoldedThreadKey === threadKey}
                    onShowAll={() => setUnfoldedThreadKey(threadKey)}
                    onSelectMessage={(id) => {
                      if (id !== messageId) setParams({ id });
                    }}
                  >
                    <MailMessageHeader
                      message={message}
                      accountEmail={accountEmail}
                      accountName={user?.name?.trim() || undefined}
                      identities={runtime?.identities ?? []}
                      unsubscribePending={actions.isUnsubscribePending}
                      onUnsubscribe={actions.handleUnsubscribe}
                      timeFormat={timeFormat}
                      timezone={userSettings?.timezone}
                    />

                    <MailMessageBody
                      messageId={messageId}
                      content={content}
                      calendar={calendar}
                      onOpenEvent={openEvent}
                      showOriginalLook={showOriginalLook}
                      identities={runtime?.identities ?? []}
                      simpleLoginPending={actions.isSimpleLoginPending}
                      onSimpleLoginAction={actions.handleSimpleLoginAction}
                    />

                    <MailAttachmentCards
                      attachments={
                        calendar.showsCalendarSection
                          ? content.displayAttachmentItems.filter(
                              ({ attachment }) => !isCalendarAttachmentMeta(attachment.type, attachment.name),
                            )
                          : content.displayAttachmentItems
                      }
                      downloadingBlobId={actions.downloadingBlobId}
                      onOpenAttachment={actions.handleOpenAttachment}
                    />
                  </MailThreadStack>
                </View>
              </MailZoomScrollView>

              <MailReaderToolbar
                bottomInset={insets.bottom}
                actions={actions}
                replyTo={replyTargetName(message, {
                  fromEmail: runtime?.session.username ?? accountEmail,
                  identities: runtime?.identities,
                })}
              />
            </View>
          )}
        </MailReaderState>
      </View>

      {preview && (
        <AttachmentPreviewModal
          visible
          name={preview.attachment.name ?? "attachment"}
          kind={preview.kind}
          theme={theme}
          loadCached={actions.loadPreview}
          onClose={actions.closePreview}
          onShare={async (cached) => {
            try {
              await shareCachedAttachment(cached);
            } catch (err) {
              toast(
                getErrorMessage(err, "Could not share attachment."),
                "error",
              );
            }
          }}
          onOpen={async (cached) => {
            try {
              await openCachedAttachment(cached);
            } catch (err) {
              toast(
                getErrorMessage(err, "Could not open attachment."),
                "error",
              );
            }
          }}
        />
      )}

      <MailMessageActionsSheet
        actions={actions}
        labels={labels}
        messageKeywords={message?.keywords}
        rawHtmlSource={content.rawHtmlSource}
        originalLook={
          canShowOriginalLook && content.htmlContent
            ? {
                showing: showOriginalLook,
                toggle: () =>
                  setOriginalLookMessageId(showOriginalLook ? null : messageId),
              }
            : null
        }
        createLabel={createLabel}
        deleteLabel={deleteLabel}
      />
    </AppScreen>
  );
}

function MailReaderState({
  content,
  children,
}: {
  content: ReturnType<typeof useMailMessageContent>;
  children: ReactNode;
}) {
  const { theme } = useTheme();
  const styles = createStyles(theme);
  if (content.message) return children;
  if (content.isMessageLoading) return <CenteredLoader theme={theme} />;
  return (
    <View style={styles.centered}>
      {content.isMessageError ? (
        <Feather
          name="alert-triangle"
          size={36}
          color={theme.colors.destructive}
        />
      ) : null}
      <Text style={styles.mutedText}>
        {content.isMessageError
          ? getErrorMessage(content.messageError, "Failed to load message")
          : "Message not found."}
      </Text>
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  const view = {
    sheet: {
      flex: 1,
      overflow: "hidden" as const,
      borderTopLeftRadius: theme.borderRadius.sheet,
      borderTopRightRadius: theme.borderRadius.sheet,
      backgroundColor: theme.colors.card,
    },
    messageBody: {
      flex: 1,
    },
    messageScroll: {
      flex: 1,
    },
    centered: {
      flex: 1,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      gap: theme.spacing["3"],
      paddingHorizontal: theme.spacing["6"],
    },
    body: {
      paddingHorizontal: theme.spacing["4"],
      paddingTop: theme.spacing["2"],
      paddingBottom: theme.spacing["6"],
    },
    thread: {
      gap: theme.spacing["5"],
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    mutedText: {
      textAlign: "center" as const,
      fontSize: theme.typography.fontSize.sm.size,
      lineHeight: theme.typography.fontSize.sm.lineHeight,
      color: theme.colors.mutedForeground,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
