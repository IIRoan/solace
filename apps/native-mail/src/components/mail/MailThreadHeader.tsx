import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import type {
  MailSenderKeyTrustState,
  MailReadState,
  MailMessageContext,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import {
  MAIL_LAYOUT,
  useMailSkin,
  type MailSkin,
} from "@workspace/native-core/components/mail/mail-ui";
import type { MailSignatureVerificationState } from "@/lib/mail/mail-crypto";
import type { JmapEmailMessage, LabelDef, MessageEncryptionState } from "@/lib/mail/types";
import { MailLabelChip } from "./MailLabelChip";
import { MailSecurityIndicator } from "./MailSecurityIndicator";

const CONVERSATION_HEIGHT = 26;

type MailThreadHeaderProps = {
  message: JmapEmailMessage;
  subject: string;
  messageCount: number;
  onOpenConversation: () => void;
  labels: LabelDef[];
  encryption: MessageEncryptionState;
  encryptedAtRest: boolean;
  signatureVerificationState?: MailSignatureVerificationState;
  readState: MailReadState;
  messageContext: MailMessageContext;
  senderKeyTrustState?: MailSenderKeyTrustState;
  onReviewSenderKey?: () => void;
};

/** The subject, then its labels, how it is protected and, in a conversation, the way to its other messages. */
export function MailThreadHeader({
  message,
  subject,
  messageCount,
  onOpenConversation,
  labels,
  encryption,
  encryptedAtRest,
  signatureVerificationState,
  senderKeyTrustState,
  onReviewSenderKey,
  readState,
  messageContext,
}: MailThreadHeaderProps) {
  const { theme } = useTheme();
  const skin = useMailSkin();
  const styles = createStyles(theme, skin);

  return (
    <View style={styles.root}>
      <Text style={styles.subject} selectable>
        {subject}
      </Text>

      <View style={styles.metaRow}>
        {messageCount > 1 ? (
          <Pressable
            testID="mail-conversation-open"
            onPress={onOpenConversation}
            hitSlop={(MAIL_LAYOUT.hitSize - CONVERSATION_HEIGHT) / 2}
            style={({ pressed }) => [styles.conversation, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={`${messageCount} messages in this conversation`}
          >
            <Text style={styles.conversationLabel}>{messageCount} messages</Text>
            <Feather name="chevron-down" size={14} color={skin.textSecondary} />
          </Pressable>
        ) : null}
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
          message={message}
        />
      </View>
    </View>
  );
}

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
    conversation: {
      height: CONVERSATION_HEIGHT,
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 3,
      paddingLeft: 10,
      paddingRight: 8,
      borderRadius: CONVERSATION_HEIGHT / 2,
      backgroundColor: theme.colors.muted,
    },
    pressed: {
      opacity: 0.6,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    subject: skin.title,
    conversationLabel: {
      fontSize: 13.5,
      lineHeight: 18,
      fontWeight: "600" as TextStyle["fontWeight"],
      color: theme.colors.foreground,
      fontVariant: ["tabular-nums"] as TextStyle["fontVariant"],
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
