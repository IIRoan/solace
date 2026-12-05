import {
  formatInUserTimezone,
  getZonedDateParts,
  resolveTimezone,
  type TimeFormat,
} from "@workspace/calendar-core";
import { KIT_HOUR_HEIGHT } from "./calendar-kit-adapter";

export type TimelineEventDensity = "compact" | "small" | "stacked";

const COMPACT_HEIGHT_PX = 22;
const TIME_VISIBLE_HEIGHT_PX = 28;

/** Smallest on-screen height for a timed event; at under 1px/minute a 5-minute one would be a sliver. */
export const TIMELINE_MIN_EVENT_HEIGHT_PX = 30;

/** Minimum minutes calendar-kit lays a timed event out with. */
export function timelineMinEventMinutes(
  hourHeight: number = KIT_HOUR_HEIGHT,
): number {
  return Math.ceil((TIMELINE_MIN_EVENT_HEIGHT_PX / hourHeight) * 60);
}

/** Duration an event occupies on screen once the minimum height applies. */
export function timelineDisplayMinutes(
  durationMinutes: number,
  hourHeight: number = KIT_HOUR_HEIGHT,
): number {
  return Math.max(durationMinutes, timelineMinEventMinutes(hourHeight));
}

export function timelineEventHeight(
  durationMinutes: number,
  hourHeight: number = KIT_HOUR_HEIGHT,
): number {
  return (durationMinutes / 60) * hourHeight;
}

export function resolveTimelineEventDensity(input: {
  durationMinutes: number;
  hourHeight?: number;
  allDay?: boolean;
}): TimelineEventDensity {
  if (input.allDay) {
    return "compact";
  }

  const height = timelineEventHeight(
    input.durationMinutes,
    input.hourHeight ?? KIT_HOUR_HEIGHT,
  );

  if (height < COMPACT_HEIGHT_PX) {
    return "compact";
  }

  if (height < TIME_VISIBLE_HEIGHT_PX) {
    return "small";
  }

  return "stacked";
}

export function timelineEventTitleLines(
  density: TimelineEventDensity,
  durationMinutes: number,
  hourHeight: number = KIT_HOUR_HEIGHT,
): number {
  if (density !== "stacked") {
    return 1;
  }

  const height = timelineEventHeight(durationMinutes, hourHeight);
  const padding = 2;
  const lineHeight = 12;
  return Math.max(
    1,
    Math.min(4, Math.floor((height - padding) / lineHeight)),
  );
}

export const TIMELINE_TITLE_LINE_HEIGHT = 17;
export const TIMELINE_TIME_LINE_HEIGHT = 16;
const TIMELINE_BLOCK_PADDING = 10;

/** What fits in a day or 3-day column: the start time joins the title once the block holds both lines. */
export function wideTimelineEventLayout(
  durationMinutes: number,
  hourHeight: number = KIT_HOUR_HEIGHT,
): { showTime: boolean; titleLines: number } {
  const space =
    timelineEventHeight(durationMinutes, hourHeight) - TIMELINE_BLOCK_PADDING;
  const showTime =
    space >= TIMELINE_TITLE_LINE_HEIGHT + TIMELINE_TIME_LINE_HEIGHT;
  const titleSpace = showTime ? space - TIMELINE_TIME_LINE_HEIGHT : space;
  return {
    showTime,
    titleLines: Math.max(
      1,
      Math.min(4, Math.floor(titleSpace / TIMELINE_TITLE_LINE_HEIGHT)),
    ),
  };
}

export function formatTimelineEventTime(
  instant: Date,
  timeFormat: TimeFormat,
  timezone: string,
): string {
  const resolvedTimezone = resolveTimezone(timezone);
  const { minutes } = getZonedDateParts(instant, resolvedTimezone);

  if (timeFormat === "24h") {
    return formatInUserTimezone(
      instant,
      resolvedTimezone,
      minutes === 0 ? "H" : "H:mm",
    );
  }

  return formatInUserTimezone(
    instant,
    resolvedTimezone,
    minutes === 0 ? "ha" : "h:mma",
  ).toLowerCase();
}
