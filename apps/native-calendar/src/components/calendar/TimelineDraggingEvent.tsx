import { useMemo } from "react";
import { Platform, StyleSheet, View, type ViewStyle } from "react-native";
import {
  DraggingEvent,
  type DraggingEventProps,
  type SelectedEventType,
} from "@howljs/calendar-kit";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { TIMELINE_EVENT_RADIUS } from "./calendar-kit-theme";
import { TimelineEventContent } from "./TimelineEventContent";
import {
  TIMELINE_MIN_EVENT_HEIGHT_PX,
  timelineDisplayMinutes,
} from "./timeline-event-content";

function durationMinutesFromKitEvent(
  event: SelectedEventType | undefined,
): number {
  const start = event?.start && "dateTime" in event.start ? event.start.dateTime : undefined;
  const end = event?.end && "dateTime" in event.end ? event.end.dateTime : undefined;
  if (!start || !end) {
    return 60;
  }

  const minutes =
    (new Date(end).getTime() - new Date(start).getTime()) / 60_000;
  return Number.isFinite(minutes) && minutes > 0 ? minutes : 60;
}

export function TimelineDraggingEvent({
  narrow,
  ...props
}: DraggingEventProps & { narrow: boolean }) {
  const { theme } = useTheme();
  const liftedStyle = useMemo<ViewStyle>(
    () => ({
      borderWidth: 0,
      borderRadius: TIMELINE_EVENT_RADIUS,
      overflow: "visible",
      // Kit sizes the drag preview from the real duration; match the resting block.
      minHeight: TIMELINE_MIN_EVENT_HEIGHT_PX,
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
    [theme.colors.overlay],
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
              durationMinutesFromKitEvent(event),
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
