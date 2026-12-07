import { useCallback } from "react";
import {
  canDuplicateEvent,
  type Calendar,
  type CalendarEvent,
} from "@workspace/calendar-core";
import { eventDuplicateInitialValues } from "../components/event/event-sheet-initial-values";
import type { EventSheetDuplicate } from "../components/event/EventSheet";
import { isOptimisticId } from "../lib/optimistic-events";

const NO_CALENDARS: Calendar[] = [];

/** Null while the event cannot be copied, e.g. before its reminders load. */
export function useEventDuplicate({
  event,
  calendars = NO_CALENDARS,
  reminders,
  remindersLoading,
  timezone,
  onDuplicate,
}: {
  event: CalendarEvent | undefined;
  calendars: Calendar[] | undefined;
  reminders: number[];
  remindersLoading: boolean;
  timezone: string;
  onDuplicate: (duplicate: EventSheetDuplicate) => void;
}): (() => void) | null {
  const duplicate = useCallback(() => {
    if (!event) return;
    const values = eventDuplicateInitialValues(event, calendars, timezone);
    if (values) onDuplicate({ values, reminders });
  }, [calendars, event, onDuplicate, reminders, timezone]);

  return event &&
    !isOptimisticId(event.id) &&
    !remindersLoading &&
    canDuplicateEvent(event, calendars)
    ? duplicate
    : null;
}
