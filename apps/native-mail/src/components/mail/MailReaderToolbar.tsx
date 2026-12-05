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
  MAIL_LAYOUT,
  useMailSkin,
  type MailSkin,
} from "@workspace/native-core/components/mail/mail-ui";
import type { MailMessageActions } from "../../hooks/use-mail-message-actions";
import {
  MAIL_READER_BAR_PADDING,
  MAIL_READER_REPLY_HEIGHT,
} from "./mail-bottom-action-bar-layout";
import { READER_BLOCK_PADDING, readerBlockColor } from "./mail-reader-layout";

interface MailReaderToolbarProps {
  bottomInset: number;
  actions: MailMessageActions;
  /** Null when the message has nobody else to reply to. */
  replyTo: string | null;
}

/** Reply field, Move and Trash; every other action is in the header's More sheet. */
export function MailReaderToolbar({
  bottomInset,
  actions,
  replyTo,
}: MailReaderToolbarProps) {
  const { theme, isDark } = useTheme();
  const skin = useMailSkin();
  const styles = createStyles(theme, skin, isDark);
  const busy = actions.isActionBusy;
  const isTrash = actions.currentMailboxRole === "trash";
  const replyLabel = replyTo ? `Reply to ${replyTo}` : "Reply";

  return (
    <View
      style={[
        styles.bar,
        { paddingBottom: Math.max(bottomInset, MAIL_READER_BAR_PADDING) },
      ]}
    >
      <Pressable
        onPress={actions.handleReply}
        disabled={busy}
        style={({ pressed }) => [
          styles.reply,
          pressed && styles.replyPressed,
          busy && styles.disabled,
        ]}
        accessibilityRole="button"
        accessibilityLabel={replyLabel}
        accessibilityState={{ disabled: busy }}
      >
        <Text style={styles.replyLabel} numberOfLines={1}>
          {`${replyLabel}…`}
        </Text>
      </Pressable>
      <BarButton
        icon="folder"
        label="Move"
        disabled={busy || actions.moveTargets.length === 0}
        onPress={() => actions.setActiveSheetView("move")}
        skin={skin}
        styles={styles}
      />
      <BarButton
        icon="trash-2"
        label={isTrash ? "Delete" : "Trash"}
        disabled={busy}
        onPress={actions.handleMoveToTrash}
        skin={skin}
        styles={styles}
      />
    </View>
  );
}

function BarButton({
  icon,
  label,
  disabled,
  onPress,
  skin,
  styles,
}: {
  icon: keyof typeof Feather.glyphMap;
  label: string;
  disabled: boolean;
  onPress: () => void;
  skin: MailSkin;
  styles: ReturnType<typeof createStyles>;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.button,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
    >
      <Feather name={icon} size={22} color={skin.textSecondary} />
    </Pressable>
  );
}

function createStyles(theme: ThemeTokens, skin: MailSkin, isDark: boolean) {
  const view = {
    bar: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 3,
      paddingTop: MAIL_READER_BAR_PADDING,
      paddingLeft: theme.spacing["4"],
      paddingRight: 10,
      backgroundColor: theme.colors.card,
    },
    reply: {
      flex: 1,
      height: MAIL_READER_REPLY_HEIGHT,
      justifyContent: "center" as const,
      marginRight: 7,
      paddingHorizontal: READER_BLOCK_PADDING,
      borderRadius: MAIL_LAYOUT.rowRadius,
      backgroundColor: readerBlockColor(theme, isDark),
    },
    replyPressed: {
      opacity: 0.7,
    },
    button: {
      width: MAIL_LAYOUT.hitSize,
      height: MAIL_LAYOUT.hitSize,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    pressed: {
      opacity: 0.6,
    },
    disabled: {
      opacity: 0.45,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    replyLabel: {
      fontSize: 16.5,
      lineHeight: 22,
      color: skin.textTertiary,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
