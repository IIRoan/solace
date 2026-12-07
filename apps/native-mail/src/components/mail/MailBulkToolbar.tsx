import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import {
  MAIL_ICON,
  mailSpacing,
  mailTypography,
} from "@workspace/native-core/components/mail/mail-ui";

export interface MailBulkToolbarProps {
  isInTrash: boolean;
  canMarkRead: boolean;
  canMarkUnread: boolean;
  busy?: boolean;
  onMarkRead: () => void;
  onMarkUnread: () => void;
  onTrash: () => void;
  onMore: () => void;
}

/** Bulk actions that fill the raised list bar while messages are selected. */
export function MailBulkToolbar({
  isInTrash,
  canMarkRead,
  canMarkUnread,
  busy = false,
  onMarkRead,
  onMarkUnread,
  onTrash,
  onMore,
}: MailBulkToolbarProps) {
  const { theme } = useTheme();
  const styles = createStyles(theme);

  return (
    <View style={styles.row}>
      <BulkAction
        icon="check-circle"
        label="Read"
        disabled={busy || !canMarkRead}
        onPress={onMarkRead}
      />
      <BulkAction
        icon="mail"
        label="Unread"
        disabled={busy || !canMarkUnread}
        onPress={onMarkUnread}
      />
      <BulkAction
        icon="trash-2"
        label={isInTrash ? "Delete" : "Trash"}
        destructive
        disabled={busy}
        onPress={onTrash}
      />
      <BulkAction
        icon="more-horizontal"
        label="More"
        disabled={busy}
        onPress={onMore}
      />
    </View>
  );
}

function BulkAction({
  icon,
  label,
  onPress,
  destructive = false,
  disabled,
}: {
  icon: keyof typeof Feather.glyphMap;
  label: string;
  onPress: () => void;
  destructive?: boolean;
  disabled: boolean;
}) {
  const { theme } = useTheme();
  const styles = createStyles(theme);
  const color = destructive
    ? theme.colors.destructive
    : theme.colors.foreground;

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.action,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
    >
      <Feather name={icon} size={MAIL_ICON.toolbar} color={color} />
      <Text style={[styles.label, { color }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    row: {
      flex: 1,
      flexDirection: "row",
      alignItems: "stretch",
    } as ViewStyle,
    action: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      gap: mailSpacing(theme).tight,
    } as ViewStyle,
    pressed: {
      opacity: 0.65,
    } as ViewStyle,
    disabled: {
      opacity: 0.45,
    } as ViewStyle,
    label: mailTypography(theme).caption as TextStyle,
  });
}
