import React, { useMemo } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import type { CalendarView } from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { formatViewDateHeader } from "./view-switcher-utils";

interface CalendarDateBarProps {
  activeView: CalendarView;
  currentDate: Date;
  weekStartDay?: number;
  timezone?: string | null;
  onForwardPress: () => void;
  onBackwardPress: () => void;
}

/** Steps the active view one page at a time without swiping. */
export function CalendarDateBar({
  activeView,
  currentDate,
  weekStartDay = 0,
  timezone,
  onForwardPress,
  onBackwardPress,
}: CalendarDateBarProps) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const dateHeader = useMemo(
    () => formatViewDateHeader(activeView, currentDate, weekStartDay, timezone),
    [activeView, currentDate, weekStartDay, timezone],
  );

  return (
    <View style={styles.container}>
      <Pressable
        onPress={onBackwardPress}
        style={({ pressed }) => [styles.navButton, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel="Navigate backward"
      >
        <Feather
          name="chevron-left"
          size={22}
          color={theme.colors.mutedForeground}
        />
      </Pressable>
      <Text
        style={styles.dateHeaderText}
        numberOfLines={1}
        accessibilityLiveRegion="polite"
      >
        {dateHeader}
      </Text>
      <Pressable
        onPress={onForwardPress}
        style={({ pressed }) => [styles.navButton, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel="Navigate forward"
      >
        <Feather
          name="chevron-right"
          size={22}
          color={theme.colors.mutedForeground}
        />
      </Pressable>
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  const view = {
    container: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      padding: theme.spacing["1"],
      borderRadius: 16,
      backgroundColor: theme.colors.muted,
    },
    navButton: {
      width: 44,
      height: 44,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    pressed: {
      opacity: 0.6,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    dateHeaderText: {
      flex: 1,
      minWidth: 0,
      fontSize: theme.typography.fontSize.base.size,
      lineHeight: theme.typography.fontSize.base.lineHeight,
      fontWeight: theme.typography.fontWeight
        .semibold as TextStyle["fontWeight"],
      color: theme.colors.foreground,
      textAlign: "center" as const,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}

export type { CalendarDateBarProps };
