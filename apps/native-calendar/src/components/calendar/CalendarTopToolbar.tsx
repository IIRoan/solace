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
import { LIST_STAGE_LABELS, utcToPickerDate, type ListHideableStage } from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { IdentityAvatar } from "@workspace/native-core/components/IdentityAvatar";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { CatIcon } from "@/components/lists/CatIcon";
import { formatCalendarHeaderTitle } from "./calendar-header-utils";
import { useCurrentDateTime } from "./useCurrentDateTime";

/** A stage the Lists page can hide: whether it is hidden, how many ideas it holds, and the toggle. */
interface StageToggle {
  hidden: boolean;
  count: number;
  toggle: () => void;
}

/** The Lists page's toolbar actions, shown in place of the month and calendars. */
interface ListsToolbarActions {
  hold: StageToggle;
  done: StageToggle;
  onOpenSearch: () => void;
  /** Missing while there is nothing for the cat to choose between. */
  onWakeCat?: () => void;
  onOpenSettings: () => void;
}

// Both toggles are eyes, so each carries its stage's mark.
const STAGE_MARK: Record<ListHideableStage, keyof typeof Feather.glyphMap> = { hold: "pause", done: "check" };

interface CalendarTopToolbarProps {
  currentDate: Date;
  timezone: string;
  /** Given only when the bottom bar has no Today button, because Lists' switch has its place. */
  onTodayPress?: () => void;
  onOpenDrawer: () => void;
  onOpenCalendars: () => void;
  onOpenAccount: () => void;
  lists?: ListsToolbarActions;
}

export function CalendarTopToolbar({
  currentDate,
  timezone,
  onTodayPress,
  onOpenDrawer,
  onOpenCalendars,
  onOpenAccount,
  lists,
}: CalendarTopToolbarProps) {
  const { theme } = useTheme();
  const { user } = useAuth();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const now = useCurrentDateTime();
  const today = utcToPickerDate(now, timezone);
  const { month, year } = formatCalendarHeaderTitle(currentDate, today);

  return (
    <View style={[styles.shell, lists && styles.listsShell]}>
      {lists ? (
        <>
          <Text
            style={[styles.titleText, styles.listsTitle]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.6}
            maxFontSizeMultiplier={1.4}
            accessibilityRole="header"
          >
            Lists
          </Text>
          <Pressable
            onPress={lists.onOpenSearch}
            style={({ pressed }) => [
              styles.iconButton,
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Search your lists"
          >
            <Feather name="search" size={21} color={theme.colors.foreground} />
          </Pressable>
          {lists.onWakeCat ? (
            <Pressable
              onPress={lists.onWakeCat}
              style={({ pressed }) => [
                styles.iconButton,
                pressed && styles.pressed,
              ]}
              accessibilityRole="button"
              accessibilityLabel="Let the cat pick"
            >
              <CatIcon size={22} color={theme.colors.foreground} />
            </Pressable>
          ) : null}
          {(["hold", "done"] as const).map((stage) => (
            <StageToggleButton
              key={stage}
              stage={stage}
              toggle={lists[stage]}
              styles={styles}
              theme={theme}
            />
          ))}
          <Pressable
            onPress={lists.onOpenSettings}
            style={({ pressed }) => [
              styles.iconButton,
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Lists settings"
          >
            <Feather
              name="settings"
              size={21}
              color={theme.colors.foreground}
            />
          </Pressable>
        </>
      ) : (
        <>
          <Pressable
            onPress={onOpenDrawer}
            style={({ pressed }) => [styles.title, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Choose date and view"
          >
            <Text
              style={styles.titleText}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.6}
              maxFontSizeMultiplier={1.4}
            >
              {month}
              {year ? <Text style={styles.year}> {year}</Text> : null}
            </Text>
            <Feather
              name="chevron-down"
              size={24}
              color={theme.colors.mutedForeground}
            />
          </Pressable>
          {onTodayPress ? (
            <Pressable
              onPress={onTodayPress}
              style={({ pressed }) => [
                styles.iconButton,
                pressed && styles.pressed,
              ]}
              accessibilityRole="button"
              accessibilityLabel="Go to today"
            >
              <View style={styles.todayTile}>
                <Text style={styles.todayNumber} allowFontScaling={false}>
                  {today.getDate()}
                </Text>
              </View>
            </Pressable>
          ) : null}
          <Pressable
            onPress={onOpenCalendars}
            style={({ pressed }) => [
              styles.iconButton,
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Calendars"
          >
            <Feather name="layers" size={21} color={theme.colors.foreground} />
          </Pressable>
        </>
      )}
      <Pressable
        onPress={onOpenAccount}
        style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel="Settings"
      >
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <IdentityAvatar
            email={user?.email}
            name={user?.name}
            src={user?.image}
            size={38}
            borderRadius={theme.borderRadius.xl}
          />
        </View>
      </Pressable>
    </View>
  );
}

function StageToggleButton({
  stage,
  toggle,
  styles,
  theme,
}: {
  stage: ListHideableStage;
  toggle: StageToggle;
  styles: ReturnType<typeof createStyles>;
  theme: ThemeTokens;
}) {
  const label = LIST_STAGE_LABELS[stage];
  return (
    <Pressable
      onPress={toggle.toggle}
      style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={
        toggle.hidden ? `Show ${label}, ${toggle.count}` : `Hide ${label}`
      }
    >
      <Feather
        name={toggle.hidden ? "eye" : "eye-off"}
        size={21}
        color={theme.colors.foreground}
      />
      <View style={styles.stageMark}>
        <Feather
          name={STAGE_MARK[stage]}
          size={11}
          color={theme.colors.foreground}
        />
      </View>
    </Pressable>
  );
}

function createStyles(theme: ThemeTokens) {
  const view = {
    shell: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: theme.spacing["1"],
      minHeight: 56,
      paddingLeft: theme.spacing["5"],
      paddingRight: 17,
      paddingBottom: 10,
      backgroundColor: theme.colors.background,
    },
    // Six buttons leave the title too little room with gaps between them.
    listsShell: {
      gap: 0,
    },
    title: {
      flex: 1,
      minWidth: 0,
      minHeight: 48,
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 6,
    },
    iconButton: {
      width: 44,
      height: 44,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    pressed: {
      opacity: 0.6,
    },
    todayTile: {
      width: 22,
      height: 22,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      borderWidth: 2,
      borderColor: theme.colors.foreground,
      borderRadius: 6,
    },
    stageMark: {
      position: "absolute" as const,
      right: 3,
      bottom: 4,
      width: 18,
      height: 18,
      borderRadius: theme.borderRadius.full,
      borderWidth: 2,
      borderColor: theme.colors.background,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      backgroundColor: theme.colors.muted,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    titleText: {
      flexShrink: 1,
      fontSize: 34,
      lineHeight: 41,
      letterSpacing: 0,
      fontWeight: theme.typography.fontWeight.bold as TextStyle["fontWeight"],
      color: theme.colors.foreground,
    },
    listsTitle: {
      flex: 1,
    },
    todayNumber: {
      fontSize: 11,
      lineHeight: 13,
      includeFontPadding: false,
      fontWeight: theme.typography.fontWeight.bold as TextStyle["fontWeight"],
      fontVariant: ["tabular-nums"] as TextStyle["fontVariant"],
      color: theme.colors.foreground,
    },
    year: {
      fontWeight: theme.typography.fontWeight.normal as TextStyle["fontWeight"],
      color: theme.colors.mutedForeground,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
