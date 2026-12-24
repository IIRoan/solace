import {
  getZonedDateParts,
  zonedDateTimeToUtc,
  type DecoratedCalendarEvent,
} from "@workspace/calendar-core";
import {
  KIT_DRAG_STEP_MINUTES,
  toKitEvent,
  type KitDroppedEvent,
  type KitResizeEdge,
} from "./calendar-kit-adapter";

interface TimelineEventStep {
  name: string;
  label: string;
  minutes?: number;
  days?: number;
  /** The end that moves; left out when the whole event does. */
  edge?: KitResizeEdge;
  shortens?: boolean;
}

const STEP = KIT_DRAG_STEP_MINUTES;

const STEPS: readonly TimelineEventStep[] = [
  { name: "move-earlier", label: `Move ${STEP} minutes earlier`, minutes: -STEP },
  { name: "move-later", label: `Move ${STEP} minutes later`, minutes: STEP },
  { name: "move-previous-day", label: "Move to the previous day", days: -1 },
  { name: "move-next-day", label: "Move to the next day", days: 1 },
  { name: "start-earlier", label: `Start ${STEP} minutes earlier`, minutes: -STEP, edge: "top" },
  { name: "start-later", label: `Start ${STEP} minutes later`, minutes: STEP, edge: "top", shortens: true },
  { name: "end-earlier", label: `End ${STEP} minutes earlier`, minutes: -STEP, edge: "bottom", shortens: true },
  { name: "end-later", label: `End ${STEP} minutes later`, minutes: STEP, edge: "bottom" },
];

type EventTimes = Pick<DecoratedCalendarEvent, "start" | "end">;

/** An edge can't be dragged closer than one step to the other, so no action gets there either. */
function stepsFor({ start, end }: EventTimes): TimelineEventStep[] {
  const minutes = (new Date(end).getTime() - new Date(start).getTime()) / 60_000;
  return STEPS.filter(({ shortens }) => !shortens || minutes >= 2 * STEP);
}

/** What a screen reader offers in place of dragging a timed event. */
export function timelineEventActions(event: EventTimes): { name: string; label: string }[] {
  return stepsFor(event).map(({ name, label }) => ({ name, label }));
}

/** A day keeps the time on the clock, also across a clock change; minutes are real minutes, like a drag. */
function shift(instant: string, { minutes = 0, days = 0 }: TimelineEventStep, timezone: string): string {
  const date = new Date(instant);
  if (days === 0) return new Date(date.getTime() + minutes * 60_000).toISOString();
  const parts = getZonedDateParts(date, timezone);
  return zonedDateTimeToUtc({ ...parts, day: parts.day + days }, timezone).toISOString();
}

/** The drop that does the same as a screen reader's action, or null for an event that can't be dragged. */
export function timelineActionDrop(
  event: DecoratedCalendarEvent,
  actionName: string,
  timezone: string,
): { dropped: KitDroppedEvent; edge?: KitResizeEdge } | null {
  const step = stepsFor(event).find(({ name }) => name === actionName);
  const { id, editable, start, end } = toKitEvent(event, timezone);
  if (!step || !editable || !start.dateTime || !end.dateTime) return null;
  return {
    dropped: {
      id,
      editable,
      start: { dateTime: step.edge === "bottom" ? start.dateTime : shift(start.dateTime, step, timezone) },
      end: { dateTime: step.edge === "top" ? end.dateTime : shift(end.dateTime, step, timezone) },
    },
    edge: step.edge,
  };
}
