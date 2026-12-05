import {
  StyleSheet,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import {
  formatMailThreadDateRange,
  type MailSenderKeyTrustState,
  type MailReadState,
  type MailMessageContext,
  getMailThreadParticipants,
  type MailThreadParticipant,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { BlobatarAvatar } from "@workspace/native-core/components/BlobatarAvatar";
import {
  useMailSkin,
  type MailSkin,
} from "@workspace/native-core/components/mail/mail-ui";
import type { MailSignatureVerificationState } from "../../lib/mail/mail-crypto";
import type {
  JmapAttachment,
  JmapEmailMessage,
  KeyedAttachment,
  LabelDef,
  MessageEncryptionState,
} from "../../lib/mail/types";
import { formatFileCount } from "../../lib/mail/reader-recipients";
import { MailAttachmentCards } from "./MailAttachmentCards";
import { MailLabelChip } from "./MailLabelChip";
import { MailSecurityIndicator } from "./MailSecurityIndicator";

const MAX_PARTICIPANT_CHIPS = 4;

type MailThreadHeaderProps = {
  subject: string;
  messages: JmapEmailMessage[];
  accountEmail?: string;
  timezone?: string;
  labels: LabelDef[];
  encryption: MessageEncryptionState;
  encryptedAtRest: boolean;
  signatureVerificationState?: MailSignatureVerificationState;
  readState: MailReadState;
  messageContext: MailMessageContext;
  senderKeyTrustState?: MailSenderKeyTrustState;
  onReviewSenderKey?: () => void;
  attachments: KeyedAttachment[];
  downloadingBlobId: string | null;
  onOpenAttachment: (attachment: JmapAttachment, cacheKey: string) => void;
};

export function MailThreadHeader({
  subject,
  messages,
  accountEmail,
  timezone,
  labels,
  encryption,
  encryptedAtRest,
  signatureVerificationState,
  senderKeyTrustState,
  onReviewSenderKey,
  readState,
  messageContext,
  attachments,
  downloadingBlobId,
  onOpenAttachment,
}: MailThreadHeaderProps) {
  const { theme } = useTheme();
  const skin = useMailSkin();
  const styles = createStyles(theme, skin);
  const isThread = messages.length > 1;
  const participants = isThread
    ? getMailThreadParticipants(messages, accountEmail)
    : [];
  const shownParticipants = participants.slice(0, MAX_PARTICIPANT_CHIPS);
  const hiddenParticipants = participants.length - shownParticipants.length;
  const dateRange = isThread
    ? formatMailThreadDateRange(messages, timezone)
    : null;

  return (
    <View style={styles.root}>
      <Text style={styles.subject} selectable>
        {subject}
      </Text>

      <View style={styles.metaRow}>
        {labels.map((label) => (
          <MailLabelChip key={label.id} name={label.name} color={label.color} />
        ))}
        <MailSecurityIndicator
          encryption={encryption}
          encryptedAtRest={encryptedAtRest}
          signatureVerificationState={signatureVerificationState}
          senderKeyTrustState={senderKeyTrustState}
          onReviewSenderKey={onReviewSenderKey}
          readState={readState}
          messageContext={messageContext}
        />
        {/* A conversation shows its files as cards below instead. */}
        {!isThread && attachments.length > 0 ? (
          <View style={styles.metaItem}>
            <Feather name="paperclip" size={15} color={skin.textTertiary} />
            <Text style={styles.metaLabel}>
              {formatFileCount(attachments.length)}
            </Text>
          </View>
        ) : null}
        {dateRange ? (
          <View style={styles.metaItem}>
            <Feather name="calendar" size={15} color={skin.textTertiary} />
            <Text style={styles.metaLabel}>{dateRange}</Text>
          </View>
        ) : null}
        {shownParticipants.map((participant) => (
          <ParticipantChip
            key={participant.email}
            participant={participant}
            styles={styles}
          />
        ))}
        {hiddenParticipants > 0 ? (
          <Text style={styles.metaLabel}>+{hiddenParticipants}</Text>
        ) : null}
      </View>

      {isThread ? (
        <MailAttachmentCards
          attachments={attachments}
          downloadingBlobId={downloadingBlobId}
          onOpenAttachment={onOpenAttachment}
        />
      ) : null}
    </View>
  );
}

function ParticipantChip({
  participant,
  styles,
}: {
  participant: MailThreadParticipant;
  styles: ThreadHeaderStyles;
}) {
  return (
    <View style={styles.participant}>
      <BlobatarAvatar
        email={participant.email}
        name={participant.name}
        size={20}
        borderRadius={6}
      />
      <Text style={styles.metaLabel} numberOfLines={1}>
        {participant.isSelf ? "You" : participant.name || participant.email}
      </Text>
    </View>
  );
}

type ThreadHeaderStyles = ReturnType<typeof createStyles>;

function createStyles(theme: ThemeTokens, skin: MailSkin) {
  const view = {
    root: {
      gap: theme.spacing["2"],
    },
    metaRow: {
      flexDirection: "row" as const,
      flexWrap: "wrap" as const,
      alignItems: "center" as const,
      columnGap: theme.spacing["4"],
      rowGap: theme.spacing["1"],
    },
    metaItem: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: theme.spacing["2"],
    },
    participant: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 6,
      maxWidth: 180,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    subject: skin.title,
    metaLabel: {
      flexShrink: 1,
      fontSize: 14,
      lineHeight: 20,
      color: skin.textSecondary,
      fontVariant: ["tabular-nums"] as TextStyle["fontVariant"],
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
