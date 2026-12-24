import { useMemo } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";
import {
  useBody,
  useDragEvent,
  useDragEventActions,
  type DraggableEventProps,
} from "@howljs/calendar-kit";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { kitEventMinutes, type KitResizeEdge } from "./calendar-kit-adapter";
import { TIMELINE_EVENT_INSET, TIMELINE_EVENT_RADIUS } from "./calendar-kit-theme";
import { TimelineEventContent } from "./TimelineEventContent";
import { TIMELINE_MIN_EVENT_HEIGHT_PX, timelineDisplayMinutes } from "./timeline-event-content";
import { useTimelineTextHourHeight } from "./timeline-hour-height";
import { useCalendarTextScale } from "./use-calendar-text-scale";

const HANDLE_TARGET = 44;
/** The handle's touch area reaches mostly outside the event, so a short one can still be tapped and moved. */
const HANDLE_OUTSIDE = 32;

/** The event picked with a long press, outlined with a handle on each edge; touches between the handles reach the event under it, which opens and moves as before. */
export function TimelineSelectedEvent({
  startUnix,
  visibleDates,
  index,
  narrow,
  time,
  onResizeStart,
}: DraggableEventProps & {
  narrow: boolean;
  time?: { label: string; color: string };
  onResizeStart: (edge: KitResizeEdge) => void;
}) {
  const { theme } = useTheme();
  const textScale = useCalendarTextScale();
  const textHourHeight = useTimelineTextHourHeight();
  const minHeight = TIMELINE_MIN_EVENT_HEIGHT_PX * textScale;
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { minuteHeight, columnWidth, start } = useBody();
  const {
    dragStartUnix,
    dragSelectedStartMinutes,
    dragSelectedDuration,
    isDraggingAnim,
    selectedEvent,
  } = useDragEvent();
  const { triggerDragSelectedEvent } = useDragEventActions();
  const left = ((visibleDates[startUnix]?.diffDays ?? 1) - 1) * columnWidth;

  const frame = useAnimatedStyle(() => ({
    top: (dragSelectedStartMinutes.value - start) * minuteHeight.value,
    height: Math.max(
      dragSelectedDuration.value * minuteHeight.value,
      minHeight,
    ),
    opacity:
      dragStartUnix.value !== -1 || dragSelectedStartMinutes.value === -1 ? 0 : 1,
  }));

  // A timed event that ends at midnight is offered a second, empty day.
  if (index > 0 || !selectedEvent) return null;

  const edge = (type: KitResizeEdge) =>
    Gesture.Tap()
      .runOnJS(true)
      .onTouchesDown(() => {
        onResizeStart(type);
        triggerDragSelectedEvent({ startIndex: 0, type });
      })
      .onTouchesUp(() => {
        isDraggingAnim.value = false;
      });

  return (
    <Animated.View
      pointerEvents="box-none"
      style={[styles.frame, { width: columnWidth, left }, frame]}
    >
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.event, { backgroundColor: selectedEvent.color ?? theme.colors.muted }]}
      >
        <TimelineEventContent
          title={selectedEvent.title ?? ""}
          titleColor={selectedEvent.titleColor ?? theme.colors.foreground}
          time={time}
          durationMinutes={timelineDisplayMinutes(
            kitEventMinutes(selectedEvent),
            textHourHeight,
          )}
          narrow={narrow}
        />
      </View>
      {(["top", "bottom"] as const).map((type) => (
        <GestureDetector key={type} gesture={edge(type)}>
          <View
            collapsable={false}
            testID={`timeline-resize-${type}`}
            style={[styles.handle, type === "top" ? styles.top : styles.bottom]}
          >
            <View style={styles.dot} />
          </View>
        </GestureDetector>
      ))}
    </Animated.View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    frame: { position: "absolute", overflow: "visible" } satisfies ViewStyle,
    event: {
      position: "absolute",
      top: 0,
      bottom: 0,
      left: TIMELINE_EVENT_INSET,
      right: TIMELINE_EVENT_INSET,
      overflow: "hidden",
      borderRadius: TIMELINE_EVENT_RADIUS,
      // An outline leaves the title exactly where it was; a border would push it in.
      outlineWidth: 2,
      outlineColor: theme.colors.primaryBase,
    } satisfies ViewStyle,
    handle: {
      position: "absolute",
      alignSelf: "center",
      width: "100%",
      maxWidth: 120,
      height: HANDLE_TARGET,
      alignItems: "center",
    } satisfies ViewStyle,
    top: { top: -HANDLE_OUTSIDE, justifyContent: "flex-end", paddingBottom: HANDLE_TARGET - HANDLE_OUTSIDE - 6 } satisfies ViewStyle,
    bottom: { bottom: -HANDLE_OUTSIDE, justifyContent: "flex-start", paddingTop: HANDLE_TARGET - HANDLE_OUTSIDE - 6 } satisfies ViewStyle,
    dot: {
      width: 12,
      height: 12,
      borderWidth: 2,
      borderColor: theme.colors.card,
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.primaryBase,
    } satisfies ViewStyle,
  });
}
