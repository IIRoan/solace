import { Pressable, StyleSheet, View } from "react-native";
import type { PackedAllDayEvent, PackedEvent } from "@howljs/calendar-kit";
import type { DecoratedCalendarEvent, TimeFormat } from "@workspace/calendar-core";
import {
  eventSpansMultipleCalendarDays,
  formatEventSpanLabel,
  getEventCalendarDayRange,
  isCancelledCalendarEvent,
} from "@workspace/calendar-core";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { resolveEventBlockColor } from "@/lib/calendar-color-utils";
import { AllDayEventContent } from "./AllDayEventContent";
import { describeAgendaEvent } from "./agenda-view-utils";
import { TimelineEventContent } from "./TimelineEventContent";
import { timelineEventActions } from "./timeline-event-accessibility";
import { timelineEventTime } from "./timeline-event-time";

/** The kit's own touchable steps aside for a screen reader (see its patch), so the block here is what it focuses. */
export function TimelineEventBlock({
  event,
  source,
  allDay,
  narrow,
  timezone,
  timeFormat,
  onEventPress,
  onEventAction,
}: {
  event: PackedEvent | PackedAllDayEvent;
  source: DecoratedCalendarEvent | undefined;
  allDay: boolean;
  narrow: boolean;
  timezone: string;
  timeFormat: TimeFormat;
  onEventPress: (event: { id: string }) => void;
  /** A move or resize picked from the screen reader's actions. */
  onEventAction: (eventId: string, actionName: string) => void;
}) {
  const { theme } = useTheme();
  const colors = resolveEventBlockColor(source?.color, theme);
  const title = source?.title ?? event.title ?? "";
  const titleColor = event.titleColor ?? colors.fg;
  const cancelled = source ? isCancelledCalendarEvent(source) : false;
  const content = allDay ? (
    <AllDayEventContent
      title={title}
      titleColor={titleColor}
      spanColor={colors.time}
      cancelled={cancelled}
      spanLabel={
        source && eventSpansMultipleCalendarDays(source, timezone)
          ? formatEventSpanLabel(source, timezone)
          : null
      }
    />
  ) : (
    <TimelineEventContent
      title={title}
      titleColor={titleColor}
      time={timelineEventTime(source, timezone, timeFormat, theme)}
      cancelled={cancelled}
      durationMinutes={event._internal.duration ?? 0}
      narrow={narrow}
    />
  );

  const accessibility = {
    accessibilityRole: "button",
    accessibilityLabel: title,
    accessibilityValue: source && {
      text: describeAgendaEvent(
        source,
        getEventCalendarDayRange(source, timezone).firstDay,
        timeFormat,
        timezone,
      ),
    },
  } as const;

  if (event.editable === false) {
    return (
      <Pressable
        {...accessibility}
        onPress={() => onEventPress(event)}
        onLongPress={() => undefined}
        style={StyleSheet.absoluteFill}
      >
        {content}
      </Pressable>
    );
  }

  return (
    <View
      accessible
      {...accessibility}
      accessibilityActions={source && !allDay ? timelineEventActions(source) : undefined}
      onAccessibilityAction={({ nativeEvent }) => onEventAction(event.id, nativeEvent.actionName)}
      onAccessibilityTap={() => onEventPress(event)}
      style={StyleSheet.absoluteFill}
    >
      {content}
    </View>
  );
}
