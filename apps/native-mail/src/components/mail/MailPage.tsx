import type { ComponentProps, ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type TextStyle, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { isNamedCalendarColor } from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { MAIL_LAYOUT, useMailSkin, type MailSkin } from "@workspace/native-core/components/mail/mail-ui";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { READER_BLOCK_PADDING, readerBlockColor } from "./mail-reader-layout";

const TILE_SIZE = 48;
const CONTROL_RADIUS = 10;

/** The one page a message is on: what Solace knows about it first, then the mail itself. */
export function MailPage({ children }: { children: ReactNode }) {
  const { theme, isDark } = useTheme();
  return (
    <View style={{ overflow: "hidden", borderRadius: MAIL_LAYOUT.rowRadius, backgroundColor: readerBlockColor(theme, isDark) }}>
      {children}
    </View>
  );
}

/** A step lighter than the page, with the page's own padding, so both line up without a border. */
export function MailPageSection({
  leading,
  title,
  titleStruck = false,
  lines,
  children,
}: {
  leading: ReactNode;
  title: string;
  titleStruck?: boolean;
  lines?: ReactNode;
  children?: ReactNode;
}) {
  const styles = usePageStyles();
  return (
    <View style={styles.section}>
      <View style={styles.summary}>
        {leading}
        <View style={styles.copy}>
          <Text style={[styles.title, titleStruck && styles.struck]}>{title}</Text>
          {lines}
        </View>
      </View>
      {children}
    </View>
  );
}

export function MailPageLine({
  children,
  tone = "default",
  struck = false,
  busy = false,
}: {
  children: ReactNode;
  tone?: "default" | "error";
  struck?: boolean;
  busy?: boolean;
}) {
  const styles = usePageStyles();
  const skin = useMailSkin();
  const text = (
    <Text style={[styles.line, tone === "error" && styles.lineError, struck && styles.struck]}>{children}</Text>
  );
  if (!busy) return text;
  return (
    <View style={styles.busyLine}>
      <ActivityIndicator size="small" color={skin.textSecondary} />
      {text}
    </View>
  );
}

/** The day an event is on, in the event's color; a plain icon without a date. */
export function MailPageTile({
  icon,
  weekday,
  day,
  color,
}: {
  icon: ComponentProps<typeof Feather>["name"];
  weekday?: string;
  day?: string;
  color?: string | null;
}) {
  const { theme } = useTheme();
  const skin = useMailSkin();
  const styles = usePageStyles();
  const tint = color && isNamedCalendarColor(color) ? theme.colors.calendar[color] : null;
  const ink = tint?.fg ?? skin.textSecondary;
  return (
    <View
      style={[styles.tile, tint ? { backgroundColor: tint.bg } : null]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {day ? (
        <>
          <Text style={[styles.tileWeekday, { color: ink }]} maxFontSizeMultiplier={1.2}>
            {weekday}
          </Text>
          <Text style={[styles.tileDay, { color: ink }]} maxFontSizeMultiplier={1.2}>
            {day}
          </Text>
        </>
      ) : (
        <Feather name={icon} size={20} color={ink} />
      )}
    </View>
  );
}

export function MailPageActions({ children }: { children: ReactNode }) {
  const styles = usePageStyles();
  return <View style={styles.actions}>{children}</View>;
}

export function MailPageButton({
  label,
  icon,
  accessibilityLabel = label,
  iconOnly = false,
  destructive = false,
  selected,
  grow = false,
  loading = false,
  disabled = false,
  onPress,
}: {
  label: string;
  icon?: ComponentProps<typeof Feather>["name"];
  accessibilityLabel?: string;
  iconOnly?: boolean;
  destructive?: boolean;
  selected?: boolean;
  grow?: boolean;
  loading?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const { theme } = useTheme();
  const styles = usePageStyles();
  const ink = selected ? theme.colors.background : theme.colors.foreground;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [
        styles.button,
        iconOnly && styles.buttonIconOnly,
        grow && styles.buttonGrow,
        selected && styles.buttonSelected,
        disabled && styles.dimmed,
        pressed && styles.pressed,
      ]}
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || loading, busy: loading, ...(selected === undefined ? {} : { selected }) }}
      accessibilityLabel={accessibilityLabel}
    >
      {loading ? (
        <ActivityIndicator size="small" color={ink} />
      ) : icon ? (
        <Feather name={icon} size={16} color={destructive ? theme.colors.destructive : ink} />
      ) : null}
      {iconOnly ? null : (
        <Text style={[styles.buttonText, { color: ink }]} numberOfLines={1} maxFontSizeMultiplier={1.4}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

function usePageStyles() {
  const { theme } = useTheme();
  const skin = useMailSkin();
  return createStyles(theme, skin);
}

function createStyles(theme: ThemeTokens, skin: MailSkin) {
  const view = {
    section: {
      gap: theme.spacing["4"],
      padding: READER_BLOCK_PADDING,
      backgroundColor: theme.colors.foreground + "0b",
    },
    summary: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: theme.spacing["4"],
    },
    copy: {
      flex: 1,
      minWidth: 0,
    },
    busyLine: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: theme.spacing["2"],
    },
    tile: {
      width: TILE_SIZE,
      height: TILE_SIZE,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      borderRadius: CONTROL_RADIUS,
      backgroundColor: theme.colors.foreground + "12",
    },
    actions: {
      flexDirection: "row" as const,
      flexWrap: "wrap" as const,
      gap: theme.spacing["2"],
    },
    button: {
      minHeight: MAIL_LAYOUT.hitSize,
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      gap: theme.spacing["2"],
      paddingHorizontal: theme.spacing["4"],
      borderRadius: CONTROL_RADIUS,
      backgroundColor: theme.colors.foreground + "12",
    },
    buttonIconOnly: {
      width: MAIL_LAYOUT.hitSize,
      paddingHorizontal: 0,
    },
    buttonGrow: {
      flexGrow: 1,
      flexBasis: 0,
      paddingHorizontal: theme.spacing["2"],
    },
    buttonSelected: {
      backgroundColor: theme.colors.foreground,
    },
    dimmed: {
      opacity: 0.6,
    },
    pressed: {
      transform: [{ scale: 0.96 }],
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    title: {
      fontSize: 16,
      lineHeight: 22,
      fontWeight: "600" as TextStyle["fontWeight"],
      color: theme.colors.foreground,
    },
    line: {
      flexShrink: 1,
      fontSize: 14.5,
      lineHeight: 21,
      color: skin.textSecondary,
      fontVariant: ["tabular-nums"] as TextStyle["fontVariant"],
    },
    lineError: {
      color: theme.colors.destructive,
    },
    struck: {
      color: theme.colors.mutedForeground,
      textDecorationLine: "line-through" as const,
    },
    tileWeekday: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: "500" as TextStyle["fontWeight"],
    },
    tileDay: {
      fontSize: 16,
      lineHeight: 18,
      fontWeight: "700" as TextStyle["fontWeight"],
      fontVariant: ["tabular-nums"] as TextStyle["fontVariant"],
    },
    buttonText: {
      fontSize: 15,
      lineHeight: 20,
      fontWeight: "500" as TextStyle["fontWeight"],
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
