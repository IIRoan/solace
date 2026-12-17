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
import Animated, {
  useAnimatedKeyboard,
  useAnimatedStyle,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import type { ListsPageState } from "../../hooks/use-lists-page";
import { ListsAddInput } from "../lists/ListsAddInput";

export type CalendarScreenMode = "calendar" | "lists";

interface CalendarBottomChromeProps {
  onTodayPress: () => void;
  onSearchPress: () => void;
  onNewEvent: () => void;
  /** For accounts with Lists the Calendar/Lists switch takes Today's place, and the Lists page's add field takes event search's. */
  lists?: ListsPageState;
}

const MODES: readonly {
  mode: CalendarScreenMode;
  icon: keyof typeof Feather.glyphMap;
  label: string;
}[] = [
  { mode: "calendar", icon: "calendar", label: "Calendar" },
  { mode: "lists", icon: "list", label: "Lists" },
];

function ModeSwitch({
  mode,
  onChange,
  styles,
  theme,
}: {
  mode: CalendarScreenMode;
  onChange: (mode: CalendarScreenMode) => void;
  styles: ChromeStyles;
  theme: ThemeTokens;
}) {
  return (
    <View style={styles.switch} accessibilityRole="tablist">
      {MODES.map((item) => {
        const selected = item.mode === mode;
        return (
          <Pressable
            key={item.mode}
            onPress={() => {
              if (!selected) onChange(item.mode);
            }}
            style={({ pressed }) => [
              styles.switchSegment,
              selected && styles.switchSelected,
              pressed && !selected && styles.pressed,
            ]}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={item.label}
          >
            <Feather
              name={item.icon}
              size={20}
              color={
                selected ? theme.colors.foreground : theme.colors.mutedForeground
              }
            />
          </Pressable>
        );
      })}
    </View>
  );
}

const BAR_HEIGHT = 64;

/** Height of the docked bar with its padding and the bottom safe area, so overlays can sit above it. */
export function calendarBottomChromeHeight(theme: ThemeTokens, bottomInset: number): number {
  return theme.spacing["2"] + BAR_HEIGHT + Math.max(bottomInset, 14);
}

export function CalendarBottomChrome({
  onTodayPress,
  onSearchPress,
  onNewEvent,
  lists,
}: CalendarBottomChromeProps) {
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const bottomPadding = Math.max(insets.bottom, 14);
  const styles = useMemo(
    () => createStyles(theme, bottomPadding),
    [theme, bottomPadding],
  );
  const keyboard = useAnimatedKeyboard();
  const listsShown = lists?.shown === true;
  // The Lists add field rides above the keyboard; the bar never moves for other fields.
  const lift = useAnimatedStyle(() => ({
    transform: [
      {
        translateY: listsShown
          ? -Math.max(keyboard.height.value - bottomPadding + 8, 0)
          : 0,
      },
    ],
  }));

  return (
    <Animated.View style={[styles.shell, lift]}>
      <View style={styles.bar}>
        {lists?.enabled ? (
          <ModeSwitch
            mode={listsShown ? "lists" : "calendar"}
            onChange={lists.setMode}
            styles={styles}
            theme={theme}
          />
        ) : (
          <Pressable
            onPress={onTodayPress}
            style={({ pressed }) => [
              styles.today,
              pressed && styles.pressedScale,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Go to today"
          >
            <Text style={styles.todayText} maxFontSizeMultiplier={1.4}>
              Today
            </Text>
          </Pressable>
        )}
        {lists && listsShown ? (
          <ListsAddInput
            value={lists.text}
            onChangeText={lists.setText}
            inputRef={lists.inputRef}
          />
        ) : (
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
        )}
        <Pressable
          onPress={
            listsShown ? () => lists?.inputRef.current?.focus() : onNewEvent
          }
          style={({ pressed }) => [
            styles.newEvent,
            pressed && styles.pressedScale,
          ]}
          accessibilityRole="button"
          accessibilityLabel={listsShown ? "Add an idea" : "Create new event"}
        >
          <Feather
            name="plus"
            size={25}
            color={theme.colors.primaryForeground}
          />
        </Pressable>
      </View>
    </Animated.View>
  );
}

type ChromeStyles = ReturnType<typeof createStyles>;

function createStyles(theme: ThemeTokens, bottomPadding: number) {
  const view = {
    shell: {
      paddingTop: theme.spacing["2"],
      paddingHorizontal: 14,
      paddingBottom: bottomPadding,
      backgroundColor: theme.colors.card,
    },
    bar: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 14,
      minHeight: BAR_HEIGHT,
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
    switch: {
      flexDirection: "row" as const,
      gap: theme.spacing["1"],
      padding: 3,
      borderRadius: 17,
      backgroundColor: theme.colors.foreground + "14",
    },
    switchSegment: {
      width: 44,
      height: 44,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      borderRadius: 14,
    },
    switchSelected: {
      backgroundColor: theme.colors.card,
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
