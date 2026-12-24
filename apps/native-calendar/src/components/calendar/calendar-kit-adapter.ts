import { addDays, differenceInCalendarDays, isSameDay, isSameWeek } from "date-fns";
import type { SelectedEventType } from "@howljs/calendar-kit";
import type {
  CalendarView,
  DecoratedCalendarEvent,
  TimeFormat,
} from "@workspace/calendar-core";
import {
  canCurrentUserModifyEvent,
  formatCalendarDayKey,
  getEventCalendarDayRange,
  getThreeDayCalendarDays,
  getWorkingDayShade,
  getZonedDateParts,
  resolveTimezone,
  spansMultipleCalendarDays,
  utcToPickerDate,
} from "@workspace/calendar-core";

/** Kit insets hour labels by the tick (8) plus 8px; `20:00` / `12 pm` must stay on one line in the remaining width. */
export function toKitHourWidth(timeFormat: TimeFormat): number {
  return timeFormat === "24h" ? 52 : 58;
}

/** A full day spans ~1.5 phone screens; below 56 a 30-minute event loses its stacked layout. */
export const KIT_HOUR_HEIGHT = 56;
/** Close to web's compact hours (85%), and still taller than a 44px touch target. */
export const KIT_COMPACT_HOUR_HEIGHT = 48;
const KIT_INITIAL_HOUR = 8;
/** Keeps what just happened in view above the current time. */
const KIT_HOURS_BEFORE_NOW = 2;
export const KIT_DRAG_STEP_MINUTES = 15;

export type TimelineKitView = Extract<CalendarView, "day" | "3day" | "week">;

export type KitWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type KitDateOrDateTime =
  | { date: string; dateTime?: never; timeZone?: never }
  | { dateTime: string; timeZone?: string; date?: never };

export type KitEventItem = {
  id: string;
  title?: string;
  color?: string;
  titleColor?: string;
  start: KitDateOrDateTime;
  end: KitDateOrDateTime;
  editable: boolean;
  encryptionState?: DecoratedCalendarEvent["encryptionState"];
};

export type KitCreateSlot = {
  date: string;
  hour: string;
};

export type KitDroppedEvent = {
  id: string;
  editable?: boolean;
  start?: KitDateOrDateTime;
  end?: KitDateOrDateTime;
};

export type KitEventMove = {
  eventId: string;
  start: string;
  end: string;
  /** One edge was dragged, so the event got longer or shorter. */
  resized: boolean;
};

type KitDropOriginal = Pick<
  DecoratedCalendarEvent,
  | "id"
  | "userId"
  | "participants"
  | "isSynced"
  | "isCancelled"
  | "start"
  | "end"
>;

function toIsoInstant(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function kitDateTime(value: KitDateOrDateTime | undefined): string | undefined {
  if (!value?.dateTime) {
    return undefined;
  }

  // The kit writes the zone's offset, which would never equal the same instant in UTC.
  const instant = new Date(value.dateTime);
  return Number.isNaN(instant.getTime()) ? undefined : instant.toISOString();
}

/** Keep the original duration when kit rounding or a week-page jump drifts the end. */
export function preserveDroppedEventDuration(
  newStartIso: string,
  originalStart: Date | string,
  originalEnd: Date | string,
): string | null {
  const durationMs =
    new Date(originalEnd).getTime() - new Date(originalStart).getTime();

  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return null;
  }

  return new Date(new Date(newStartIso).getTime() + durationMs).toISOString();
}

/** Ignore kit page changes while an event is being dragged. */
export function shouldSyncTimelineDate(isDragging: boolean): boolean {
  return !isDragging;
}

/** After a drop, commit the destination day only when it actually changed. */
export function shouldCommitDragVisibleDate(
  destination: Date,
  currentDateKey: string,
): boolean {
  return toKitInitialDate(destination) !== currentDateKey;
}

export const KIT_NUMBER_OF_DAYS: Record<TimelineKitView, number> = {
  day: 1,
  "3day": 3,
  week: 7,
};

export function toKitFirstDay(weekStartDay: number): KitWeekday {
  const normalized = ((weekStartDay % 7) + 7) % 7;
  return (normalized === 0 ? 7 : normalized) as KitWeekday;
}

export type KitDayShadeRegion = {
  start: number;
  end: number;
  backgroundColor: string;
  enableBackgroundInteraction: true;
};

/** Full-day kit `unavailableHours` regions keyed by kit weekday, tinting columns like the web month grid. */
export function toKitDayShadeRegions(
  workingDays: readonly number[],
  colors: { workday: string; weekend: string },
): Record<string, KitDayShadeRegion[]> {
  const regions: Record<string, KitDayShadeRegion[]> = {};
  for (let day = 0; day < 7; day++) {
    const shade = getWorkingDayShade(day, workingDays);
    if (!shade) continue;
    regions[String(toKitFirstDay(day))] = [
      {
        start: 0,
        end: 1440,
        backgroundColor: colors[shade],
        enableBackgroundInteraction: true,
      },
    ];
  }
  return regions;
}

export function toKitHourFormat(timeFormat: TimeFormat): string {
  return timeFormat === "24h" ? "HH:mm" : "h a";
}

/** The kit pages only whole weeks; a paged 3-day view snaps to week-aligned windows, so 3-day scrolls by day like day view. */
export function kitScrollByDay(view: TimelineKitView): boolean {
  return view !== "week";
}

/** Calendar-kit starts a 3-day window at `selectedDate`; Solace (and web) center yesterday through tomorrow on it. */
export function toKitPageDate(
  view: TimelineKitView,
  selectedDate: Date,
): Date {
  if (view === "3day") {
    return getThreeDayCalendarDays(selectedDate)[0];
  }

  return selectedDate;
}

export function fromKitPageDate(view: TimelineKitView, kitDate: Date): Date {
  if (view === "3day") {
    return addDays(kitDate, 1);
  }

  return kitDate;
}

function timelineShowsDay(
  view: TimelineKitView,
  selectedDate: Date,
  day: Date,
  weekStartDay: number,
): boolean {
  if (view === "day") return isSameDay(selectedDate, day);
  if (view === "3day") {
    return Math.abs(differenceInCalendarDays(selectedDate, day)) <= 1;
  }
  return isSameWeek(selectedDate, day, {
    weekStartsOn: (((weekStartDay % 7) + 7) % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6,
  });
}

/** The hour at the top of the grid: just before now while today is on it, otherwise the start of the day's business. */
export function timelineScrollHour(input: {
  view: TimelineKitView;
  selectedDate: Date;
  now: Date;
  timezone: string;
  weekStartDay: number;
}): number {
  const { view, selectedDate, now, timezone, weekStartDay } = input;
  const today = utcToPickerDate(now, timezone);
  if (!timelineShowsDay(view, selectedDate, today, weekStartDay)) {
    return KIT_INITIAL_HOUR;
  }
  const { hours, minutes } = getZonedDateParts(now, timezone);
  return Math.max(0, hours + minutes / 60 - KIT_HOURS_BEFORE_NOW);
}

export function toKitInitialDate(date: Date): string {
  return formatCalendarDayKey(date);
}

export function parseKitVisibleDate(value: string, timezone: string): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split("-").map(Number);
    return new Date(year, month - 1, day);
  }

  return utcToPickerDate(new Date(value), resolveTimezone(timezone));
}

function shouldUseKitAllDayDate(
  event: DecoratedCalendarEvent,
  timezone: string,
): boolean {
  if (event.allDay) {
    return true;
  }

  return spansMultipleCalendarDays(
    new Date(event.start),
    new Date(event.end),
    timezone,
    { allDay: false },
  );
}

export function toKitEvent(
  event: DecoratedCalendarEvent,
  timezone: string,
  colors?: { color?: string; titleColor?: string },
): KitEventItem {
  const resolvedTimezone = resolveTimezone(timezone);

  if (shouldUseKitAllDayDate(event, resolvedTimezone)) {
    const { firstDay, lastDay } = getEventCalendarDayRange(
      event,
      resolvedTimezone,
    );

    return {
      id: event.id,
      title: event.title,
      color: colors?.color,
      titleColor: colors?.titleColor,
      editable: canCurrentUserModifyEvent(event),
      encryptionState: event.encryptionState,
      start: { date: formatCalendarDayKey(firstDay) },
      end: { date: formatCalendarDayKey(lastDay) },
    };
  }

  return {
    id: event.id,
    title: event.title,
    color: colors?.color,
    titleColor: colors?.titleColor,
    editable: canCurrentUserModifyEvent(event),
    encryptionState: event.encryptionState,
    start: {
      dateTime: new Date(event.start).toISOString(),
      timeZone: resolvedTimezone,
    },
    end: {
      dateTime: new Date(event.end).toISOString(),
      timeZone: resolvedTimezone,
    },
  };
}

/** The edge of a selected event that was dragged. */
export type KitResizeEdge = "top" | "bottom";

/** A dragged edge moves that end only, so the kit's own guess at the other one is ignored. */
function kitResizeToEventMove(
  edge: KitResizeEdge,
  dropped: { id: string; start: string; end: string },
  original: KitDropOriginal,
): KitEventMove | null {
  const start = edge === "top" ? dropped.start : toIsoInstant(original.start);
  const end = edge === "top" ? toIsoInstant(original.end) : dropped.end;
  const unchanged =
    start === toIsoInstant(original.start) && end === toIsoInstant(original.end);
  return unchanged || start >= end
    ? null
    : { eventId: dropped.id, start, end, resized: true };
}

export function kitDropToEventMove(
  dropped: KitDroppedEvent,
  original?: KitDropOriginal,
  edge?: KitResizeEdge,
): KitEventMove | null {
  if (dropped.editable === false) {
    return null;
  }

  if (original && !canCurrentUserModifyEvent(original)) {
    return null;
  }

  const start = kitDateTime(dropped.start);
  const droppedEnd = kitDateTime(dropped.end);

  if (!start || !droppedEnd) {
    return null;
  }

  if (edge && original) {
    return kitResizeToEventMove(edge, { id: dropped.id, start, end: droppedEnd }, original);
  }

  const end =
    original?.start != null && original.end != null
      ? (preserveDroppedEventDuration(start, original.start, original.end) ??
        droppedEnd)
      : droppedEnd;

  if (
    original?.start != null &&
    original.end != null &&
    toIsoInstant(original.start) === start &&
    toIsoInstant(original.end) === end
  ) {
    return null;
  }

  return { eventId: dropped.id, start, end, resized: false };
}

export function kitDropToVisibleDate(
  dropped: KitDroppedEvent,
  timezone: string,
): Date | null {
  const start = kitDateTime(dropped.start);
  if (!start) {
    return null;
  }

  return parseKitVisibleDate(start, timezone);
}

/** A range swept on the timeline as UTC instants; null when the kit sends dates without times. */
export function kitCreatedRangeToInstants(created: {
  start: KitDateOrDateTime;
  end: KitDateOrDateTime;
}): { start: string; end: string } | null {
  const start = new Date(kitDateTime(created.start) ?? "");
  const end = new Date(kitDateTime(created.end) ?? "");
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
    return null;
  }
  return { start: start.toISOString(), end: end.toISOString() };
}

export function kitBackgroundToCreateSlot(
  slot: KitDateOrDateTime,
  timezone: string,
): KitCreateSlot {
  const resolvedTimezone = resolveTimezone(timezone);

  if ("date" in slot && slot.date) {
    return {
      date: formatCalendarDayKey(
        parseKitVisibleDate(slot.date, resolvedTimezone),
      ),
      hour: "0",
    };
  }

  if (!("dateTime" in slot) || !slot.dateTime) {
    return { date: formatCalendarDayKey(new Date()), hour: "0" };
  }

  const instant = new Date(slot.dateTime);
  const pickerDate = utcToPickerDate(instant, resolvedTimezone);
  const parts = getZonedDateParts(instant, resolvedTimezone);

  return {
    date: formatCalendarDayKey(pickerDate),
    hour: String(parts.hours),
  };
}

export function kitEventMinutes(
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
