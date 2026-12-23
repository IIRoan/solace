import type { TextStyle, ViewStyle } from "react-native";
import type { DeepPartial, ThemeConfigs } from "@howljs/calendar-kit";
import type { ThemeTokens } from "@workspace/design-tokens";
import type { TimelineKitView } from "./calendar-kit-adapter";

export const TIMELINE_EVENT_RADIUS = 9;
/** Keeps events off the column lines on both sides. */
export const TIMELINE_EVENT_INSET = 2;

export function toKitTheme(
  theme: ThemeTokens,
  view: TimelineKitView,
  textScale = 1,
): DeepPartial<ThemeConfigs> {
  const { semibold, bold, medium } = theme.typography.fontWeight as Record<
    string,
    TextStyle["fontWeight"]
  >;
  // Only three columns are wide enough for "Thu 3" on one line.
  const inline = view === "3day";
  const numberSize = (inline ? 34 : 30) * textScale;
  // The kit draws the day names with font scaling off, so their size carries the scale.
  const dayName: TextStyle = {
    color: theme.colors.mutedForeground,
    fontSize: (inline ? 15 : 12) * textScale,
    fontWeight: "400",
    marginBottom: inline ? 0 : 2,
  };
  const dayNumber: TextStyle = {
    color: theme.colors.foreground + "CC",
    fontSize: (inline ? 18 : 15) * textScale,
    fontWeight: semibold,
    fontVariant: ["tabular-nums"],
  };
  const dayNumberContainer: ViewStyle = {
    width: inline ? "auto" : numberSize,
    height: numberSize,
    borderRadius: 11,
  };

  return {
    colors: {
      primary: theme.colors.primaryBase,
      onPrimary: theme.colors.primaryForeground,
      background: theme.colors.card,
      onBackground: theme.colors.foreground,
      border: theme.colors.border + "80",
      text: theme.colors.foreground,
      surface: theme.colors.muted,
      onSurface: theme.colors.mutedForeground,
    },
    headerBackgroundColor: theme.colors.card,
    headerBorderColor: "transparent",
    singleDayBorderColor: "transparent",
    dayBarBorderColor: "transparent",
    hourBackgroundColor: theme.colors.card,
    hourBorderColor: "transparent",
    hourTextStyle: {
      color: theme.colors.mutedForeground,
      fontSize: 12,
      lineHeight: 14,
      fontVariant: ["tabular-nums"],
      includeFontPadding: false,
      textAlign: "right",
      paddingLeft: 0,
      paddingRight: 0,
    },
    dayContainer: {
      flexDirection: inline ? "row" : "column",
      minHeight: 44,
      columnGap: theme.spacing["2"],
    },
    dayName,
    dayNumber,
    dayNumberContainer,
    todayName: { ...dayName, color: theme.colors.foreground },
    todayNumberContainer: {
      ...dayNumberContainer,
      width: numberSize,
      backgroundColor: theme.colors.primaryBase,
    },
    todayNumber: {
      ...dayNumber,
      color: theme.colors.primaryForeground,
      fontWeight: bold,
    },
    nowIndicatorColor: theme.colors.primaryBase,
    eventContainerStyle: {
      borderRadius: TIMELINE_EVENT_RADIUS,
      transform: [{ translateX: TIMELINE_EVENT_INSET }],
      overflow: "hidden",
    },
    eventTitleStyle: {
      fontSize: 12,
      fontWeight: medium,
      color: theme.colors.primaryForeground,
    },
  };
}
