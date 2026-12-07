import { resolveTimezone } from "@workspace/calendar-core";
import type { EventSheetMode } from "../components/event/EventSheet";
import { useCategories } from "./use-categories";
import { useEventReminders } from "./use-event-reminders";
import {
  useEventSheetCalendars,
  useEventSheetEvent,
  useEventSheetSettings,
} from "./use-event-sheet-queries";

/** Everything the event drawer reads, and whether its current body still waits for any of it. */
export function useEventSheetData(
  mode: EventSheetMode | null,
  visible: boolean,
  editing: boolean,
) {
  const isCreate = mode?.type === "create";
  const eventId = mode && mode.type !== "create" ? mode.eventId : undefined;
  const { data: event, isLoading: eventLoading } = useEventSheetEvent(
    eventId,
    visible,
  );
  const { data: calendars, isLoading: calendarsLoading } =
    useEventSheetCalendars(visible);
  const { data: settings } = useEventSheetSettings(visible);
  const { data: categories } = useCategories(visible);
  const { reminders, isLoading: remindersLoading } = useEventReminders(
    eventId,
    event?.reminder,
    visible && !isCreate,
  );

  return {
    isCreate,
    eventId,
    event,
    calendars,
    settings,
    categories,
    reminders,
    remindersLoading,
    timezone: resolveTimezone(settings?.timezone),
    // Create needs no server data; editing waits for saved reminders because the form seeds them once.
    isLoading:
      !isCreate &&
      (calendarsLoading ||
        (eventLoading && !event) ||
        (editing && remindersLoading)),
  };
}
