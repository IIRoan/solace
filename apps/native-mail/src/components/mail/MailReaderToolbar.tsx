import type { ReactNode } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { Feather, FontAwesome } from "@expo/vector-icons";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import {
  MAIL_LAYOUT,
  useMailPalette,
  useMailSkin,
} from "@workspace/native-core/components/mail/mail-ui";
import type { MailMessageActions } from "@/hooks/use-mail-message-actions";
import { restoreToInboxLabel } from "@/lib/mail/mail-helpers";
import { mailBarBottomPadding } from "./mail-bottom-action-bar-layout";

const REPLY_HEIGHT = 48;

interface MailReaderToolbarProps {
  bottomInset: number;
  actions: MailMessageActions;
  /** Null when the message has nobody else to reply to. */
  replyTo: string | null;
}

/** Raised bar like the list's: Reply as its accent button filling the room the icons leave, then Archive (Inbox for mail already filed away), Star, Move, Trash and More. */
export function MailReaderToolbar({
  bottomInset,
  actions,
  replyTo,
}: MailReaderToolbarProps) {
  const { theme } = useTheme();
  const skin = useMailSkin();
  const palette = useMailPalette();
  const styles = createStyles(theme);
  const busy = actions.isActionBusy;
  const isTrash = actions.currentMailboxRole === "trash";

  return (
    <View style={[styles.dock, { paddingBottom: mailBarBottomPadding(bottomInset) }]}>
      <View style={styles.bar}>
        <Pressable
          onPress={actions.handleReply}
          disabled={busy}
          style={({ pressed }) => [styles.reply, pressed && styles.replyPressed, busy && styles.disabled]}
          accessibilityRole="button"
          accessibilityLabel={replyTo ? `Reply to ${replyTo}` : "Reply"}
          accessibilityState={{ disabled: busy }}
        >
          <Feather name="corner-up-left" size={18} color={theme.colors.primaryForeground} />
          <Text style={styles.replyLabel} numberOfLines={1}>Reply</Text>
        </Pressable>
        {actions.canArchive ? (
          <BarButton label="Archive" disabled={busy} onPress={actions.handleArchive} styles={styles}>
            <Feather name="archive" size={21} color={skin.textSecondary} />
          </BarButton>
        ) : (
          <BarButton
            label={restoreToInboxLabel(actions.currentMailboxRole)}
            disabled={busy || !actions.inboxMailboxId}
            onPress={actions.handleRestoreToInbox}
            styles={styles}
          >
            <Feather name="inbox" size={21} color={skin.textSecondary} />
          </BarButton>
        )}
        <BarButton
          label={actions.isFlagged ? "Unstar" : "Star"}
          disabled={actions.isStarPending}
          onPress={actions.handleToggleStar}
          styles={styles}
        >
          <FontAwesome
            name={actions.isFlagged ? "star" : "star-o"}
            size={20}
            color={actions.isFlagged ? palette.star : skin.textSecondary}
          />
        </BarButton>
        <BarButton
          label="Move"
          disabled={busy || actions.moveTargets.length === 0}
          onPress={() => actions.setActiveSheetView("move")}
          styles={styles}
        >
          <Feather name="folder" size={21} color={skin.textSecondary} />
        </BarButton>
        <BarButton
          label={isTrash ? "Delete" : "Trash"}
          disabled={busy}
          onPress={actions.handleMoveToTrash}
          styles={styles}
        >
          <Feather name="trash-2" size={21} color={skin.textSecondary} />
        </BarButton>
        <BarButton label="More" disabled={busy} onPress={() => actions.setActiveSheetView("menu")} styles={styles}>
          <Feather name="more-horizontal" size={22} color={skin.textSecondary} />
        </BarButton>
      </View>
    </View>
  );
}

function BarButton({
  label,
  disabled,
  onPress,
  styles,
  children,
}: {
  label: string;
  disabled: boolean;
  onPress: () => void;
  styles: ReturnType<typeof createStyles>;
  children: ReactNode;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.button, pressed && styles.pressed, disabled && styles.disabled]}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
    >
      {children}
    </Pressable>
  );
}

function createStyles(theme: ThemeTokens) {
  const view = {
    dock: {
      paddingTop: MAIL_LAYOUT.bottomBarPaddingTop,
      paddingHorizontal: MAIL_LAYOUT.bottomBarMargin,
      backgroundColor: theme.colors.card,
    },
    bar: {
      height: MAIL_LAYOUT.bottomBarHeight,
      flexDirection: "row" as const,
      alignItems: "center" as const,
      paddingLeft: 8,
      paddingRight: 4,
      borderRadius: 24,
      backgroundColor: theme.colors.muted,
    },
    reply: {
      flexGrow: 1,
      height: REPLY_HEIGHT,
      marginRight: theme.spacing["2"],
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      gap: theme.spacing["2"],
      paddingHorizontal: 18,
      borderRadius: 17,
      backgroundColor: theme.colors.primaryBase,
    },
    replyPressed: {
      transform: [{ scale: 0.96 }],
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
      flexShrink: 1,
      fontSize: 16,
      lineHeight: 21,
      fontWeight: "600" as TextStyle["fontWeight"],
      color: theme.colors.primaryForeground,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
