import { useMemo } from "react";
import { Platform, StyleSheet, View, type ViewStyle } from "react-native";
import { DraggingEvent, type DraggingEventProps } from "@howljs/calendar-kit";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { kitEventMinutes } from "./calendar-kit-adapter";
import { TIMELINE_EVENT_RADIUS } from "./calendar-kit-theme";
import { TimelineEventContent } from "./TimelineEventContent";
import {
  TIMELINE_MIN_EVENT_HEIGHT_PX,
  timelineDisplayMinutes,
} from "./timeline-event-content";
import { useTimelineTextHourHeight } from "./timeline-hour-height";
import { useCalendarTextScale } from "./use-calendar-text-scale";

export function TimelineDraggingEvent({
  narrow,
  ...props
}: DraggingEventProps & { narrow: boolean }) {
  const { theme } = useTheme();
  const textScale = useCalendarTextScale();
  const textHourHeight = useTimelineTextHourHeight();
  const liftedStyle = useMemo<ViewStyle>(
    () => ({
      borderWidth: 0,
      borderRadius: TIMELINE_EVENT_RADIUS,
      overflow: "visible",
      // Kit sizes the drag preview from the real duration; match the resting block.
      minHeight: TIMELINE_MIN_EVENT_HEIGHT_PX * textScale,
      ...Platform.select({
        ios: {
          shadowColor: theme.colors.overlay,
          shadowOffset: { width: 0, height: 4 },
          shadowOpacity: 0.18,
          shadowRadius: 8,
        },
        android: {
          elevation: 6,
        },
        default: {},
      }),
    }),
    [textScale, theme.colors.overlay],
  );

  return (
    <DraggingEvent
      {...props}
      containerStyle={liftedStyle}
      TopEdgeComponent={<View />}
      BottomEdgeComponent={<View />}
      renderEvent={(event) => (
        <View style={styles.chip}>
          <TimelineEventContent
            title={event?.title ?? ""}
            titleColor={event?.titleColor ?? theme.colors.primaryForeground}
            durationMinutes={timelineDisplayMinutes(
              kitEventMinutes(event),
              textHourHeight,
            )}
            narrow={narrow}
          />
        </View>
      )}
    />
  );
}

const styles = StyleSheet.create({
  chip: {
    flex: 1,
    overflow: "hidden",
    borderRadius: TIMELINE_EVENT_RADIUS,
  } satisfies ViewStyle,
});
