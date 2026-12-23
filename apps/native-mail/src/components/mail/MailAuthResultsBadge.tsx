import React from "react";
import { Alert, Pressable } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useMailPalette } from "@workspace/native-core/components/mail/mail-ui";
import {
  getMailAuthNotice,
  type MailAuthResultsFields,
  type MailSignatureNoticeInput,
  type MailSimpleLoginFields,
} from "@workspace/calendar-core";

type MailAuthResultsBadgeProps = {
  message: MailAuthResultsFields & MailSimpleLoginFields;
  security: MailSignatureNoticeInput;
};

export function MailAuthResultsBadge({
  message,
  security,
}: MailAuthResultsBadgeProps) {
  const { theme } = useTheme();
  const palette = useMailPalette();
  const notice = getMailAuthNotice(message, security);
  if (!notice) return null;
  const { tone, label, summary } = notice;
  const icon = tone === "fail" ? "alert-octagon" : "shield";
  const color =
    tone === "pass"
      ? palette.success
      : tone === "fail"
        ? theme.colors.destructive
        : theme.colors.mutedForeground;

  return (
    <Pressable
      onPress={() => Alert.alert(label, summary.join("\n"))}
      hitSlop={16}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Feather name={icon} size={13} color={color} />
    </Pressable>
  );
}
