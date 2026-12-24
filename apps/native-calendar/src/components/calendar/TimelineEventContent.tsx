import { StyleSheet, Text, View, type TextStyle, type ViewStyle } from "react-native";
import {
  TIMELINE_TIME_LINE_HEIGHT,
  TIMELINE_TITLE_LINE_HEIGHT,
  resolveTimelineEventDensity,
  timelineEventTitleLines,
  wideTimelineEventLayout,
} from "./timeline-event-content";
import { useTimelineTextHourHeight } from "./timeline-hour-height";
import { GRID_TEXT_MAX_SCALE, useGridLineHeightScale } from "./use-calendar-text-scale";

const NARROW_LINE_HEIGHT = { stacked: 12, small: 11, compact: 10 } as const;

interface TimelineEventContentProps {
  title: string;
  titleColor: string;
  /** Start time and its colour; dropped when the block is too short for it. */
  time?: { label: string; color: string };
  cancelled?: boolean;
  durationMinutes: number;
  /** Week columns only fit the small title. */
  narrow?: boolean;
}

export function TimelineEventContent({
  title,
  titleColor,
  time,
  cancelled = false,
  durationMinutes,
  narrow = false,
}: TimelineEventContentProps) {
  const hourHeight = useTimelineTextHourHeight();
  const lineScale = useGridLineHeightScale();
  if (narrow) {
    const density = resolveTimelineEventDensity({ durationMinutes, hourHeight });
    const compact = density === "compact";
    return (
      <View style={[styles.root, compact ? styles.rootCompact : styles.rootNarrow]}>
        <Text
          style={[
            styles.titleNarrow,
            compact ? styles.titleCompact : null,
            density === "small" ? styles.titleSmall : null,
            { color: titleColor, lineHeight: NARROW_LINE_HEIGHT[density] * lineScale },
            cancelled ? styles.titleCancelled : null,
          ]}
          numberOfLines={timelineEventTitleLines(density, durationMinutes, hourHeight)}
          ellipsizeMode="clip"
          // Android's default strategy balances lines by splitting words that would fit.
          textBreakStrategy="simple"
          maxFontSizeMultiplier={GRID_TEXT_MAX_SCALE}
        >
          {title}
        </Text>
      </View>
    );
  }

  const { showTime, titleLines } = wideTimelineEventLayout(durationMinutes, hourHeight);
  return (
    <View style={[styles.root, styles.rootWide]}>
      <Text
        style={[
          styles.title,
          { color: titleColor, lineHeight: TIMELINE_TITLE_LINE_HEIGHT * lineScale },
          cancelled ? styles.titleCancelled : null,
        ]}
        numberOfLines={titleLines}
        maxFontSizeMultiplier={GRID_TEXT_MAX_SCALE}
      >
        {title}
      </Text>
      {time && showTime ? (
        <Text
          style={[
            styles.time,
            { color: time.color, lineHeight: TIMELINE_TIME_LINE_HEIGHT * lineScale },
          ]}
          numberOfLines={1}
          maxFontSizeMultiplier={GRID_TEXT_MAX_SCALE}
        >
          {time.label}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignSelf: "stretch",
    minWidth: 0,
    overflow: "hidden",
    justifyContent: "flex-start",
  } satisfies ViewStyle,
  rootWide: {
    paddingHorizontal: 7,
    paddingVertical: 5,
  } satisfies ViewStyle,
  rootCompact: {
    paddingHorizontal: 3,
    paddingTop: 0,
  } satisfies ViewStyle,
  rootNarrow: {
    paddingHorizontal: 2,
    paddingTop: 2,
  } satisfies ViewStyle,
  title: {
    fontSize: 13,
    fontWeight: "600",
    includeFontPadding: false,
  } satisfies TextStyle,
  time: {
    fontSize: 13,
    fontVariant: ["tabular-nums"],
    includeFontPadding: false,
  } satisfies TextStyle,
  titleNarrow: {
    fontSize: 10,
    letterSpacing: -0.2,
    fontWeight: "600",
    includeFontPadding: false,
  } satisfies TextStyle,
  titleCompact: {
    fontSize: 8,
    fontWeight: "500",
  } satisfies TextStyle,
  titleSmall: {
    fontSize: 9,
  } satisfies TextStyle,
  titleCancelled: {
    textDecorationLine: "line-through",
  } satisfies TextStyle,
});
