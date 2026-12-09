import React from "react";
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
import { IdentityAvatar } from "@workspace/native-core/components/IdentityAvatar";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import {
  MAIL_LAYOUT,
  useMailSkin,
  type MailSkin,
} from "@workspace/native-core/components/mail/mail-ui";

const ACCOUNT_AVATAR_SIZE = 38;

export interface MailTopToolbarProps {
  mailboxName: string;
  unreadCount: number;
  filterActive: boolean;
  onOpenMailboxes: () => void;
  onOpenFilter: () => void;
  onOpenAccount: () => void;
}

/** Mail header: mailbox title that opens the drawer, the list filter and the account avatar. */
export function MailTopToolbar({
  mailboxName,
  unreadCount,
  filterActive,
  onOpenMailboxes,
  onOpenFilter,
  onOpenAccount,
}: MailTopToolbarProps) {
  const { theme } = useTheme();
  const { user } = useAuth();
  const skin = useMailSkin();
  const styles = createStyles(theme, skin);

  return (
    <View style={styles.shell}>
      <Pressable
        onPress={onOpenMailboxes}
        style={({ pressed }) => [styles.titleButton, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={`${mailboxName}${unreadCount > 0 ? `, ${unreadCount} unread` : ""}. Switch mailbox`}
      >
        <Text style={styles.title} numberOfLines={1}>
          {mailboxName}
        </Text>
        {unreadCount > 0 ? (
          <Text style={styles.count}>
            {unreadCount > 999 ? "999+" : unreadCount}
          </Text>
        ) : null}
        <Feather name="chevron-down" size={24} color={skin.textTertiary} />
      </Pressable>
      <View style={styles.actions}>
        <Pressable
          onPress={onOpenFilter}
          style={({ pressed }) => [styles.hit, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={
            filterActive ? "Filter messages, filter on" : "Filter messages"
          }
        >
          <Feather
            name="filter"
            size={22}
            color={filterActive ? skin.accent : skin.textSecondary}
          />
        </Pressable>
        <Pressable
          onPress={onOpenAccount}
          style={({ pressed }) => [styles.hit, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Settings"
        >
          <IdentityAvatar
            email={user?.email}
            name={user?.name}
            src={user?.image}
            size={ACCOUNT_AVATAR_SIZE}
            borderRadius={theme.borderRadius.xl}
          />
        </Pressable>
      </View>
    </View>
  );
}

function createStyles(theme: ThemeTokens, skin: MailSkin) {
  const view = {
    shell: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "space-between" as const,
      gap: theme.spacing["2"],
      minHeight: 56,
      paddingLeft: theme.spacing["5"],
      paddingRight: theme.spacing["4"],
      paddingBottom: theme.spacing["2"],
      backgroundColor: theme.colors.background,
    },
    titleButton: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      flexShrink: 1,
      gap: theme.spacing["2"],
      minHeight: MAIL_LAYOUT.hitSize,
    },
    actions: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: theme.spacing["2"],
    },
    hit: {
      width: MAIL_LAYOUT.hitSize,
      height: MAIL_LAYOUT.hitSize,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    pressed: {
      opacity: 0.6,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    title: {
      ...skin.largeTitle,
      flexShrink: 1,
    },
    count: {
      ...skin.largeTitle,
      fontVariant: ["tabular-nums"] as TextStyle["fontVariant"],
      color: skin.accent,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
