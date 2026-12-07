import React from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/ui/select";
import { Bell, Calendar, BookOpen, Clock, Keyboard } from "lucide-react";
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
  PaletteNavRow,
  PaletteSection,
  PaletteSelectRow,
  PaletteView,
} from "./palette-ui";
import { PALETTE_COMPACT_SELECT_CLASS } from "./palette-styles";
import { SettingToggleRow } from "./setting-toggle-row";

interface CalendarDefaultsSettingsProps {
  localSettings: UserSettings;
  updateSetting: <K extends keyof UserSettings>(
    key: K,
    value: UserSettings[K],
  ) => void;
  goBack: () => void;
  workingDaysList: number[];
}

export function CalendarDefaultsSettings({
  localSettings,
  updateSetting,
  goBack,
  workingDaysList,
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
    } catch (error) {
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
    <PaletteView title="Calendar Defaults" onBack={goBack}>
      <PaletteSection>
        <PaletteSelectRow icon={BookOpen} label="Default calendar">
          <Select
            value={defaultCalendar?.id}
            onValueChange={handleDefaultCalendarChange}
          >
            <SelectTrigger
              aria-label="Default calendar"
              className={`w-auto min-w-[140px] whitespace-nowrap ${PALETTE_COMPACT_SELECT_CLASS}`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {editableCalendars.map((calendar) => (
                <SelectItem key={calendar.id} value={calendar.id}>
                  {calendar.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </PaletteSelectRow>

        <PaletteSelectRow icon={Calendar} label="Default view">
          <Select
            value={localSettings.defaultView}
            onValueChange={(value) =>
              updateSetting("defaultView", value as CalendarView)
            }
          >
            <SelectTrigger
              aria-label="Default view"
              className={`w-auto min-w-[120px] whitespace-nowrap ${PALETTE_COMPACT_SELECT_CLASS}`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="month">Month</SelectItem>
              <SelectItem value="week">Week</SelectItem>
              <SelectItem value="3day">3 Days</SelectItem>
              <SelectItem value="day">Day</SelectItem>
              <SelectItem value="agenda">Agenda</SelectItem>
            </SelectContent>
          </Select>
        </PaletteSelectRow>

        <PaletteSelectRow icon={Clock} label="Default event duration">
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
            <SelectContent>
              {eventDurationOptions(localSettings.defaultEventDuration).map(
                (option) => (
                  <SelectItem key={option.value} value={String(option.value)}>
                    {option.label}
                  </SelectItem>
                ),
              )}
            </SelectContent>
          </Select>
        </PaletteSelectRow>

        <PaletteSelectRow icon={Bell} label="Default reminder">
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
            <SelectContent>
              {DEFAULT_REMINDER_SETTING_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={String(option.value)}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </PaletteSelectRow>

        <PaletteSelectRow icon={Calendar} label="First day of week">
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
            <SelectContent>
              {WORKING_DAYS.map((day) => (
                <SelectItem key={day.value} value={String(day.value)}>
                  {day.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </PaletteSelectRow>
      </PaletteSection>

      <PaletteSection label="Working Days">
        {WORKING_DAYS.map((day) => (
          <PaletteNavRow
            key={day.value}
            icon={Calendar}
            label={day.label}
            onClick={() => toggleWorkingDay(day.value)}
            checked={workingDaysList.includes(day.value)}
          />
        ))}
      </PaletteSection>

      <PaletteSection label="Keyboard">
        <SettingToggleRow
          checked={keyboardShortcuts}
          description="Single keys switch views and dates; press ? for the list."
          icon={Keyboard}
          label="Keyboard shortcuts"
          onToggle={() => updateSetting("keyboardShortcuts", !keyboardShortcuts)}
        />
      </PaletteSection>
    </PaletteView>
  );
}
