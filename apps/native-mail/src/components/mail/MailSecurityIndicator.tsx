import React from "react";
import { Alert, Pressable, StyleSheet, Text } from "react-native";
import { Feather } from "@expo/vector-icons";
import {
  getMailSecurityNotice,
  MAIL_READABLE_METADATA,
  MAIL_KEY_CONTINUITY_ENABLED,
  isVerifiedMailSignature,
  type MailSenderKeyTrustState,
  type MailReadState,
  type MailMessageContext,
  type UnsignedMailFields,
} from "@workspace/calendar-core";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import type { ThemeTokens } from "@workspace/design-tokens";
import type { MailSignatureVerificationState } from "@/lib/mail/mail-crypto";
import type { MessageEncryptionState } from "@/lib/mail/types";

type MailSecurityIndicatorProps = {
  encryption: MessageEncryptionState;
  encryptedAtRest: boolean;
  signatureVerificationState?: MailSignatureVerificationState;
  readState: MailReadState;
  messageContext?: MailMessageContext;
  senderKeyTrustState?: MailSenderKeyTrustState;
  onReviewSenderKey?: () => void;
  message?: UnsignedMailFields;
};

export function MailSecurityIndicator(props: MailSecurityIndicatorProps) {
  const { theme } = useTheme();
  const styles = createStyles(theme);
  const meta = getMailSecurityNotice({
    messageState: props.encryption,
    accountEncryptedAtRest: props.encryptedAtRest,
    signatureVerificationState: props.signatureVerificationState,
    senderKeyTrustState: props.senderKeyTrustState,
    readState: props.readState,
    messageContext: props.messageContext,
    message: props.message,
  });
  const readingLimit = props.readState === "read_limit";
  const warning = meta.tone === "warning";
  const signature = props.readState === "decrypted" ? props.signatureVerificationState : undefined;
  if (!warning && !readingLimit && !isVerifiedMailSignature(signature) && signature !== "attached_key") return null;

  return (
    <Pressable
      onPress={() => {
        const description = `${meta.description}\n\n${MAIL_READABLE_METADATA}`;
        if (
          MAIL_KEY_CONTINUITY_ENABLED &&
          props.senderKeyTrustState?.kind === "key_changed" &&
          props.onReviewSenderKey
        ) {
          Alert.alert(meta.label, description, [
            { text: "Cancel", style: "cancel" },
            { text: "Review sender key", onPress: props.onReviewSenderKey },
          ]);
        } else Alert.alert(meta.label, description);
      }}
      style={styles.button}
      accessibilityRole="button"
      accessibilityLabel={meta.label}
    >
      <Feather
        name={readingLimit ? "info" : warning ? "alert-triangle" : "shield"}
        size={16}
        color={warning ? theme.colors.destructive : theme.colors.mutedForeground}
      />
      <Text style={[styles.label, warning && styles.warning]}>
        {meta.label}
      </Text>
    </Pressable>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    button: {
      flexShrink: 1,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      minWidth: 44,
      minHeight: 44,
    },
    label: {
      flexShrink: 1,
      fontSize: 14,
      lineHeight: 20,
      color: theme.colors.mutedForeground,
    },
    warning: {
      color: theme.colors.destructive,
    },
  });
}
