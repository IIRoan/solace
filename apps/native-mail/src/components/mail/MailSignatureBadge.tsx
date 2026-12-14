import { useMailSignerReview } from "@workspace/calendar-client/use-mail-trust-review";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import {
  getMailSignatureNotice,
  mailSignerPrompt,
  type MailSignatureNoticeInput,
  type PgpSignatureVerificationState,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";

export function MailSignatureBadge(props: MailSignatureNoticeInput) {
  const { theme } = useTheme();
  const notice = getMailSignatureNotice(props);
  if (!notice) return null;
  const styles = createStyles(theme);
  const warning = notice.tone === "warning";
  const icon = notice.confirmed ? "check-circle"
    : warning ? "alert-triangle"
    : props.signatureVerificationState === "not_signed" ? "key" : "edit-3";
  const color = warning
    ? theme.colors.destructive
    : notice.confirmed
      ? theme.colors.success
      : theme.colors.mutedForeground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={notice.caption ?? notice.label}
      accessibilityHint={notice.description}
      style={styles.badge}
      hitSlop={14}
      onPress={() => Alert.alert(notice.label, notice.description)}
    >
      <Feather name={icon} size={16} color={color} />
      {notice.caption ? (
        <Text style={[styles.caption, { color }]} numberOfLines={1}>{notice.caption}</Text>
      ) : null}
    </Pressable>
  );
}

export function MailSignerPrompt({
  review,
  signature,
  recheck,
}: {
  review: () => Promise<boolean>;
  signature: PgpSignatureVerificationState;
  recheck: () => Promise<unknown>;
}) {
  const { theme } = useTheme();
  const { toast } = useToast();
  const styles = createStyles(theme);
  const { busy, open } = useMailSignerReview(review, toast, recheck);
  return (
    <View style={styles.prompt}>
      <Text style={styles.text}>{mailSignerPrompt(signature)}</Text>
      <Pressable accessibilityRole="button" disabled={busy} onPress={open} style={styles.button}>
        <Text style={styles.action}>Review key</Text>
      </Pressable>
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    badge: { flexDirection: "row", alignItems: "center", gap: theme.spacing["1"] },
    caption: { fontSize: theme.typography.fontSize.xs.size, fontWeight: "500" },
    prompt: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["3"],
      paddingHorizontal: theme.spacing["3"],
      paddingVertical: theme.spacing["2"],
      backgroundColor: theme.colors.muted,
      borderRadius: theme.borderRadius.md,
    },
    text: { flex: 1, color: theme.colors.foreground, fontSize: theme.typography.fontSize.sm.size },
    button: { minHeight: 44, justifyContent: "center" },
    action: {
      color: theme.colors.primaryBase,
      fontWeight: "600",
      fontSize: theme.typography.fontSize.sm.size,
    },
  });
}
