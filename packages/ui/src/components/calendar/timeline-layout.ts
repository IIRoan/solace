import { getZonedDateParts, isSameCalendarDayInTimezone } from "@workspace/calendar-core";

import { EndHour, StartHour } from "./constants";
import { CalendarEvent } from "./types";

const DAY_MINUTES = 24 * 60;

/** Shorter chips cannot hold a line of text; a 20-minute event is exactly this tall. */
const MIN_CHIP_HEIGHT = 20;

interface TimelineLayoutOptions {
  cellHeight: number;
  startHour?: number;
  timezone: string;
}

export interface PositionedTimelineEvent {
  event: CalendarEvent;
  top: number;
  height: number;
  left: number;
  width: number;
  zIndex: number;
}

/** Places a day's timed events by wall clock, in equal columns wherever their chips would touch. */
export function layoutTimelineEvents(
  events: CalendarEvent[],
  day: Date,
  { cellHeight, startHour = 0, timezone }: TimelineLayoutOptions,
): PositionedTimelineEvent[] {
  const minuteOfDay = (instant: Date, outsideDay: number) => {
    if (!isSameCalendarDayInTimezone(instant, day, timezone)) return outsideDay;
    const { hours, minutes } = getZonedDateParts(instant, timezone);
    return hours * 60 + minutes;
  };
  const chips = events
    .map((event) => {
      const start = minuteOfDay(new Date(event.start), 0);
      const end = minuteOfDay(new Date(event.end), DAY_MINUTES);
      return {
        event,
        top: (start / 60 - startHour) * cellHeight,
        height: Math.max(((end - start) / 60) * cellHeight, MIN_CHIP_HEIGHT),
        column: 0,
      };
    })
    .sort((a, b) => a.top - b.top || b.height - a.height);

  const positioned: PositionedTimelineEvent[] = [];
  let cluster: typeof chips = [];
  let columnBottoms: number[] = [];
  const closeCluster = () => {
    const width = 1 / columnBottoms.length;
    for (const { event, top, height, column } of cluster) {
      positioned.push({ event, top, height, left: column * width, width, zIndex: 10 + column });
    }
    cluster = [];
    columnBottoms = [];
  };

  for (const chip of chips) {
    if (columnBottoms.every((bottom) => bottom <= chip.top)) closeCluster();
    const free = columnBottoms.findIndex((bottom) => bottom <= chip.top);
    chip.column = free === -1 ? columnBottoms.length : free;
    columnBottoms[chip.column] = chip.top + chip.height;
    cluster.push(chip);
  }
  closeCluster();

  return positioned;
}

/** Quarter-hour rows in a time grid column, from StartHour to the end of EndHour. */
export const TIME_GRID_QUARTERS = (EndHour - StartHour + 1) * 4;

export type TimeGridRangeMode = "create" | "resize-start" | "resize-end";

export type TimeGridQuarterRange = { startQuarter: number; endQuarter: number };

/** Quarters a pointer drag covers, end exclusive and never under one quarter; a resize keeps its other edge at `anchorQuarter`. */
export function normalizeTimeGridRange(
  anchorQuarter: number,
  currentQuarter: number,
  mode: TimeGridRangeMode,
): TimeGridQuarterRange {
  const clamp = (quarter: number) =>
    Math.min(Math.max(quarter, 0), TIME_GRID_QUARTERS);
  if (mode === "resize-end") {
    const startQuarter = clamp(anchorQuarter);
    return {
      startQuarter,
      endQuarter: clamp(Math.max(currentQuarter + 1, startQuarter + 1)),
    };
  }
  if (mode === "resize-start") {
    const endQuarter = clamp(anchorQuarter);
    return {
      startQuarter: clamp(Math.min(currentQuarter, endQuarter - 1)),
      endQuarter,
    };
  }
  return {
    startQuarter: clamp(Math.min(anchorQuarter, currentQuarter)),
    endQuarter: clamp(Math.max(anchorQuarter, currentQuarter) + 1),
  };
}
