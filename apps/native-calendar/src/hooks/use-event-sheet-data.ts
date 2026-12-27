import { resolveTimezone } from "@workspace/calendar-core";
import type { EventSheetMode } from "@/components/event/EventSheet";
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
  const {
    eventId,
    event,
    isLoading: eventLoading,
    refetch: refetchEvent,
  } = useEventSheetEvent(mode, visible);
  const { data: calendars, isLoading: calendarsLoading } =
    useEventSheetCalendars(visible);
  const { data: settings } = useEventSheetSettings(visible);
  const { data: categories } = useCategories(visible);
  // An occurrence edited alone has a row, and reminders, of its own.
  const { reminders, isLoading: remindersLoading, isUnread: remindersUnread } = useEventReminders(
    event?.id ?? eventId,
    event?.reminder,
    visible && !isCreate,
  );

  return {
    isCreate,
    eventId,
    event,
    refetchEvent,
    calendars,
    settings,
    categories,
    reminders,
    remindersLoading,
    remindersUnread,
    timezone: resolveTimezone(settings?.timezone),
    // Create needs no server data; editing waits for saved reminders because the form seeds them once.
    isLoading:
      !isCreate &&
      (calendarsLoading ||
        (eventLoading && !event) ||
        (editing && remindersLoading)),
  };
}
