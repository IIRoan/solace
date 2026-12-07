import { useMemo, type ComponentProps } from "react";
import { View } from "react-native";
import type {
  CalendarEvent,
  RecurrenceEditScope,
  UserSettings,
} from "@workspace/calendar-core";
import { EventForm } from "./EventForm";
import type { EventSheetMode } from "./EventSheet";
import { eventSheetInitialValues } from "./event-sheet-initial-values";
import type { EventSheetStyles } from "./event-sheet-styles";

type EventFormProps = ComponentProps<typeof EventForm>;

export function EventSheetForm({
  mode,
  event,
  editScope,
  reminders,
  settings,
  timezone,
  calendars = [],
  styles,
  ...form
}: {
  mode: EventSheetMode | null;
  event: CalendarEvent | undefined;
  editScope: RecurrenceEditScope | undefined;
  reminders: number[];
  settings: UserSettings | undefined;
  timezone: string;
  calendars: EventFormProps["calendars"] | undefined;
  styles: EventSheetStyles;
} & Pick<
  EventFormProps,
  | "ref"
  | "categories"
  | "serverErrors"
  | "isSubmitting"
  | "onSubmit"
  | "onCancel"
  | "timeFormat"
>) {
  const isCreate = mode?.type === "create";
  const defaultDuration = settings?.defaultEventDuration;
  const initialValues = useMemo(
    () => eventSheetInitialValues(mode, event, timezone, defaultDuration),
    [event, mode, timezone, defaultDuration],
  );
  return (
    <View style={styles.editBody}>
      <EventForm
        {...form}
        key={isCreate ? "create" : `edit-${mode?.eventId}-${editScope ?? "none"}`}
        actionsPlacement="external"
        calendars={calendars}
        initialValues={initialValues}
        initialReminders={isCreate ? mode.duplicate?.reminders : reminders}
        timezone={timezone}
        isCreate={isCreate}
        defaultDurationMinutes={defaultDuration}
        defaultReminderMinutes={settings?.defaultReminderMinutes}
      />
    </View>
  );
}
