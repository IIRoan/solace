import React from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/ui/select";
import {
  DEFAULT_REMINDER_MINUTES,
  DEFAULT_REMINDER_SETTING_OPTIONS,
  eventDurationOptions,
  partitionCalendarsByKind,
} from "@workspace/calendar-core";
import type { UserSettings } from "@/lib/types/calendar";
import type { CalendarView } from "@workspace/ui/components/calendar";
import { WORKING_DAYS } from "./constants";
import { useSharedCalendarData } from "@/components/calendar-data-provider";
import { toast } from "@workspace/ui/lib/toast";
import {
  PaletteDayChips,
  PaletteNavRow,
  PaletteSection,
  PaletteSegmentedControl,
  PaletteSelectRow,
  PaletteSettingRow,
  PaletteView,
} from "./palette-ui";
import {
  PALETTE_COMPACT_SELECT_CLASS,
  PALETTE_SELECT_CONTENT_CLASS,
  PALETTE_SELECT_ITEM_CLASS,
} from "./palette-styles";
import { SettingToggleRow } from "./setting-toggle-row";

const VIEW_SEGMENTS: { value: CalendarView; label: string }[] = [
  { value: "day", label: "Day" },
  { value: "3day", label: "3 Days" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "agenda", label: "Agenda" },
];

const DAY_CHIP_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const WORKING_DAY_CHIPS = DAY_CHIP_ORDER.flatMap((value) => {
  const entry = WORKING_DAYS.find((day) => day.value === value);
  return entry
    ? [{ value: entry.value, label: entry.label, short: entry.label.slice(0, 1) }]
    : [];
});

interface CalendarDefaultsSettingsProps {
  localSettings: UserSettings;
  updateSetting: <K extends keyof UserSettings>(
    key: K,
    value: UserSettings[K],
  ) => void;
  goBack: () => void;
  workingDaysList: number[];
  onOpenRiftbound?: () => void;
}

export function CalendarDefaultsSettings({
  localSettings,
  updateSetting,
  goBack,
  workingDaysList,
  onOpenRiftbound,
}: CalendarDefaultsSettingsProps) {
  const { calendars, updateCalendar, refetchCalendars } =
    useSharedCalendarData();
  const editableCalendars = partitionCalendarsByKind(calendars).ownedCalendars;
  const defaultCalendar =
    editableCalendars.find((calendar) => calendar.isDefault) ||
    editableCalendars[0];

  const handleDefaultCalendarChange = async (calendarId: string) => {
    try {
      const calendar = editableCalendars.find((item) => item.id === calendarId);
      if (!calendar) return;

      await updateCalendar(calendarId, {
        isDefault: true,
      });

      await refetchCalendars();
      toast.success(`Set "${calendar.name}" as default`);
    } catch {
      toast.error(
        "Default calendar not changed. Check your connection and try again.",
      );
    }
  };

  const toggleWorkingDay = (dayValue: number) => {
    const currentWorkingDays = [...workingDaysList];
    const dayIndex = currentWorkingDays.indexOf(dayValue);
    if (dayIndex > -1) {
      currentWorkingDays.splice(dayIndex, 1);
    } else {
      currentWorkingDays.push(dayValue);
    }
    updateSetting("workingDays", JSON.stringify(currentWorkingDays.sort()));
  };

  const keyboardShortcuts = localSettings.keyboardShortcuts !== false;
  const defaultReminder =
    localSettings.defaultReminderMinutes ?? DEFAULT_REMINDER_MINUTES;

  return (
    <PaletteView
      title="Calendar"
      subtitle="Default view, event timing, and working schedule."
      onBack={goBack}
      showPrivacyFooter
    >
      <PaletteSection label="Defaults">
        <PaletteSettingRow
          label="Default view"
          description="Opening layout when you launch Calendar"
        >
          <PaletteSegmentedControl
            label="Default view"
            value={localSettings.defaultView}
            options={VIEW_SEGMENTS}
            onValueChange={(value) => updateSetting("defaultView", value)}
          />
        </PaletteSettingRow>

        <PaletteSelectRow
          label="Default calendar"
          description="Where new events are saved"
        >
          <Select
            value={defaultCalendar?.id}
            onValueChange={handleDefaultCalendarChange}
          >
            <SelectTrigger
              aria-label="Default calendar"
              className={`w-auto min-w-[140px] whitespace-nowrap ${PALETTE_COMPACT_SELECT_CLASS}`}
            >
              <SelectValue placeholder="Select calendar" />
            </SelectTrigger>
            <SelectContent className={PALETTE_SELECT_CONTENT_CLASS}>
              {editableCalendars.map((calendar) => (
                <SelectItem
                  key={calendar.id}
                  value={calendar.id}
                  className={PALETTE_SELECT_ITEM_CLASS}
                >
                  {calendar.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </PaletteSelectRow>

        <PaletteSelectRow
          label="Default event duration"
          description="Starting length for new events"
        >
          <Select
            value={String(localSettings.defaultEventDuration)}
            onValueChange={(value) =>
              updateSetting("defaultEventDuration", Number(value))
            }
          >
            <SelectTrigger
              aria-label="Default event duration"
              className={`w-auto min-w-[120px] whitespace-nowrap ${PALETTE_COMPACT_SELECT_CLASS}`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={PALETTE_SELECT_CONTENT_CLASS}>
              {eventDurationOptions(localSettings.defaultEventDuration).map(
                (option) => (
                  <SelectItem
                    key={option.value}
                    value={String(option.value)}
                    className={PALETTE_SELECT_ITEM_CLASS}
                  >
                    {option.label}
                  </SelectItem>
                ),
              )}
            </SelectContent>
          </Select>
        </PaletteSelectRow>

        <PaletteSelectRow
          label="Default reminder"
          description="Applied automatically to new events"
        >
          <Select
            value={String(defaultReminder)}
            onValueChange={(value) =>
              updateSetting("defaultReminderMinutes", Number(value))
            }
          >
            <SelectTrigger
              aria-label="Default reminder"
              className={`w-auto min-w-[140px] whitespace-nowrap ${PALETTE_COMPACT_SELECT_CLASS}`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={PALETTE_SELECT_CONTENT_CLASS}>
              {DEFAULT_REMINDER_SETTING_OPTIONS.map((option) => (
                <SelectItem
                  key={option.value}
                  value={String(option.value)}
                  className={PALETTE_SELECT_ITEM_CLASS}
                >
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </PaletteSelectRow>
      </PaletteSection>

      <PaletteSection label="Week">
        <PaletteSelectRow label="First day of week">
          <Select
            value={String(localSettings.weekStartDay)}
            onValueChange={(value) =>
              updateSetting("weekStartDay", Number(value))
            }
          >
            <SelectTrigger
              aria-label="First day of week"
              className={`w-auto min-w-[120px] whitespace-nowrap ${PALETTE_COMPACT_SELECT_CLASS}`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={PALETTE_SELECT_CONTENT_CLASS}>
              {WORKING_DAYS.map((day) => (
                <SelectItem
                  key={day.value}
                  value={String(day.value)}
                  className={PALETTE_SELECT_ITEM_CLASS}
                >
                  {day.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </PaletteSelectRow>

        <PaletteSettingRow
          label="Working days"
          description="Highlighted softly on week and month grids"
        >
          <PaletteDayChips
            days={WORKING_DAY_CHIPS}
            selected={workingDaysList}
            onToggle={toggleWorkingDay}
          />
        </PaletteSettingRow>
      </PaletteSection>

      <PaletteSection label="Shortcuts and integrations">
        <SettingToggleRow
          checked={keyboardShortcuts}
          description="Single keys switch views and dates; press ? for the list."
          label="Keyboard shortcuts"
          onToggle={() =>
            updateSetting("keyboardShortcuts", !keyboardShortcuts)
          }
        />
        {onOpenRiftbound ? (
          <PaletteNavRow
            label="Riftbound"
            description="Import public store tournaments while Calendar is open"
            onClick={onOpenRiftbound}
          />
        ) : null}
      </PaletteSection>
    </PaletteView>
  );
}
