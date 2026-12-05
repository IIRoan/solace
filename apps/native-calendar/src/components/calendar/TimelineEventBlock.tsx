import { Pressable, StyleSheet } from "react-native";
import type { PackedAllDayEvent, PackedEvent } from "@howljs/calendar-kit";
import type { DecoratedCalendarEvent, TimeFormat } from "@workspace/calendar-core";
import {
  eventSpansMultipleCalendarDays,
  formatClockTime,
  formatEventSpanLabel,
  isCancelledCalendarEvent,
} from "@workspace/calendar-core";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { resolveEventBlockColor } from "../../lib/calendar-color-utils";
import { AllDayEventContent } from "./AllDayEventContent";
import { TimelineEventContent } from "./TimelineEventContent";

export function TimelineEventBlock({
  event,
  source,
  allDay,
  narrow,
  timezone,
  timeFormat,
  onEventPress,
}: {
  event: PackedEvent | PackedAllDayEvent;
  source: DecoratedCalendarEvent | undefined;
  allDay: boolean;
  narrow: boolean;
  timezone: string;
  timeFormat: TimeFormat;
  onEventPress: (eventId: string) => void;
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
      time={
        source
          ? {
              label: formatClockTime(
                new Date(source.start),
                timezone,
                timeFormat,
              ),
              color: colors.time,
            }
          : undefined
      }
      cancelled={cancelled}
      durationMinutes={event._internal.duration ?? 0}
      narrow={narrow}
    />
  );

  if (event.editable !== false) {
    return content;
  }

  return (
    <Pressable
      onPress={() => onEventPress(event.id)}
      onLongPress={() => undefined}
      style={StyleSheet.absoluteFill}
    >
      {content}
    </Pressable>
  );
}
