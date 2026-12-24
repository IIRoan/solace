import { StyleSheet, View } from "react-native";
import { isCalendarAttachmentMeta } from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useUserTimeFormat } from "@workspace/native-core/hooks/use-user-time-format";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import type { useMailMessageCalendar } from "@/hooks/use-mail-message-calendar";
import type { useMailMessageContent } from "@/hooks/use-mail-message-content";
import type { MailMessageActions } from "@/hooks/use-mail-message-actions";
import { useMailReaderBody } from "@/hooks/use-mail-reader-body";
import type { MailReaderAnalysis } from "@workspace/mail-reader/protocol";
import { reviewMailSenderKey } from "@/lib/mail/mail-trust";
import type { JmapEmailMessage, LabelDef } from "@/lib/mail/types";
import { getAllMessageLabels } from "@/lib/mail/use-labels";
import { openCalendarEvent } from "@/lib/open-calendar-event";
import { MailAttachmentCards } from "./MailAttachmentCards";
import { MailMessageBody } from "./MailMessageBody";
import { MailSignerPrompt } from "./MailSignatureBadge";
import { MailMessageHeader } from "./MailMessageHeader";
import { MailThreadHeader } from "./MailThreadHeader";

type MailReaderPageProps = {
  message: JmapEmailMessage;
  messageId: string;
  content: ReturnType<typeof useMailMessageContent>;
  calendar: ReturnType<typeof useMailMessageCalendar>;
  actions: MailMessageActions;
  labels: LabelDef[];
  accountEmail?: string;
  accountName?: string;
  flipped: boolean;
  analysis: MailReaderAnalysis | null;
  onAnalysis: (analysis: MailReaderAnalysis) => void;
  onOpenConversation: () => void;
};

/** The open message laid straight on the sheet: subject, sender, what Solace knows, the mail and its files. */
export function MailReaderPage({
  message,
  messageId,
  content,
  calendar,
  actions,
  labels,
  accountEmail,
  accountName,
  flipped,
  analysis,
  onAnalysis,
  onOpenConversation,
}: MailReaderPageProps) {
  const { theme } = useTheme();
  const { toast } = useToast();
  const timeFormat = useUserTimeFormat();
  const styles = createStyles(theme);
  const { runtime } = content;
  const timezone = calendar.userSettings?.timezone ?? undefined;
  const body = useMailReaderBody(messageId, content, calendar, { flipped, analysis, onAnalysis });
  const subject = message.subject?.trim() || "(no subject)";

  const reviewSenderKey = () => {
    const email = message.from?.[0]?.email;
    if (!runtime || !email) return;
    void reviewMailSenderKey(email).then(
      () => toast("Reopen this message to check its sender key again.", "success"),
      () => toast("The sender key could not be reviewed. Saved keys were kept.", "error"),
    );
  };
  const openEvent = (eventId: string) => {
    void openCalendarEvent(eventId).then(
      (opened) => {
        if (!opened) toast("Install Solace Calendar to open this event", "error");
      },
      () => toast("Could not open this event.", "error"),
    );
  };

  return (
    <View style={styles.page}>
      <MailThreadHeader
        message={message}
        subject={subject}
        messageCount={content.threadMessages.length}
        onOpenConversation={onOpenConversation}
        labels={getAllMessageLabels(message, labels)}
        encryption={content.encryption}
        encryptedAtRest={Boolean(runtime?.encryptedAtRest)}
        signatureVerificationState={content.decryptResult?.signatureVerificationState}
        senderKeyTrustState={content.decryptResult?.senderKeyTrustState}
        onReviewSenderKey={reviewSenderKey}
        readState={content.readState}
        messageContext={content.messageContext}
      />

      <MailMessageHeader
        message={message}
        accountEmail={accountEmail}
        accountName={accountName}
        identities={runtime?.identities ?? []}
        unsubscribePending={actions.isUnsubscribePending}
        onUnsubscribe={actions.handleUnsubscribe}
        timeFormat={timeFormat}
        timezone={timezone}
        trackers={body.trackers}
        signatureVerificationState={content.decryptResult?.signatureVerificationState}
        senderKeyTrustState={content.decryptResult?.senderKeyTrustState}
        readState={content.readState}
      />

      {content.readState === "decrypted" && content.decryptResult?.reviewSigner ? (
        <MailSignerPrompt
          key={messageId}
          signature={content.decryptResult.signatureVerificationState}
          review={content.decryptResult.reviewSigner}
          recheck={content.recheckSigner}
        />
      ) : null}

      <MailMessageBody
        messageId={messageId}
        content={content}
        calendar={calendar}
        body={body}
        onOpenEvent={openEvent}
        accountEmail={accountEmail}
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
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    page: {
      gap: theme.spacing["4"],
    },
  });
}
