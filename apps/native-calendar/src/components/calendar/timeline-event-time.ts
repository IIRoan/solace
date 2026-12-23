import {
  formatClockTime,
  type DecoratedCalendarEvent,
  type TimeFormat,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { resolveEventBlockColor } from "@/lib/calendar-color-utils";

/** The start time under an event's title, in the lighter shade of its colour. */
export function timelineEventTime(
  source: DecoratedCalendarEvent | undefined,
  timezone: string,
  timeFormat: TimeFormat,
  theme: ThemeTokens,
) {
  if (!source) return undefined;
  return {
    label: formatClockTime(new Date(source.start), timezone, timeFormat),
    color: resolveEventBlockColor(source.color, theme).time,
  };
}
