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
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";

interface CalendarBottomChromeProps {
  onTodayPress: () => void;
  onSearchPress: () => void;
  onNewEvent: () => void;
}

export function CalendarBottomChrome({
  onTodayPress,
  onSearchPress,
  onNewEvent,
}: CalendarBottomChromeProps) {
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(
    () => createStyles(theme, insets.bottom),
    [theme, insets.bottom],
  );

  return (
    <View style={styles.shell}>
      <View style={styles.bar}>
        <Pressable
          onPress={onTodayPress}
          style={({ pressed }) => [styles.today, pressed && styles.pressedScale]}
          accessibilityRole="button"
          accessibilityLabel="Go to today"
        >
          <Text style={styles.todayText} maxFontSizeMultiplier={1.4}>
            Today
          </Text>
        </Pressable>
        <Pressable
          onPress={onSearchPress}
          style={({ pressed }) => [styles.search, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Search events"
        >
          <Feather
            name="search"
            size={19}
            color={theme.colors.mutedForeground}
          />
          <Text
            style={styles.searchText}
            numberOfLines={1}
            maxFontSizeMultiplier={1.4}
          >
            Search events
          </Text>
        </Pressable>
        <Pressable
          onPress={onNewEvent}
          style={({ pressed }) => [
            styles.newEvent,
            pressed && styles.pressedScale,
          ]}
          accessibilityRole="button"
          accessibilityLabel="Create new event"
        >
          <Feather
            name="plus"
            size={25}
            color={theme.colors.primaryForeground}
          />
        </Pressable>
      </View>
    </View>
  );
}

function createStyles(theme: ThemeTokens, bottomInset: number) {
  const view = {
    shell: {
      paddingTop: theme.spacing["2"],
      paddingHorizontal: 14,
      paddingBottom: Math.max(bottomInset, 14),
      backgroundColor: theme.colors.card,
    },
    bar: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 14,
      minHeight: 64,
      paddingHorizontal: theme.spacing["2"],
      borderRadius: 24,
      backgroundColor: theme.colors.muted,
    },
    today: {
      minHeight: 48,
      justifyContent: "center" as const,
      paddingHorizontal: 18,
      borderRadius: 17,
      backgroundColor: theme.colors.foreground + "14",
    },
    search: {
      flex: 1,
      minWidth: 0,
      minHeight: 48,
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: theme.spacing["3"],
    },
    newEvent: {
      width: 48,
      height: 48,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      borderRadius: 17,
      backgroundColor: theme.colors.primaryBase,
    },
    pressed: {
      opacity: 0.6,
    },
    pressedScale: {
      transform: [{ scale: 0.96 }],
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    todayText: {
      fontSize: theme.typography.fontSize.base.size,
      lineHeight: theme.typography.fontSize.base.lineHeight,
      fontWeight: theme.typography.fontWeight
        .semibold as TextStyle["fontWeight"],
      color: theme.colors.foreground,
    },
    searchText: {
      flexShrink: 1,
      fontSize: theme.typography.fontSize.base.size,
      lineHeight: theme.typography.fontSize.base.lineHeight,
      color: theme.colors.mutedForeground,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
