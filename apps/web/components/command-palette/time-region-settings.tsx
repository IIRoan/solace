import React, { useState } from "react";
import { Globe, Clock } from "lucide-react";
import type { UserSettings } from "@workspace/calendar-core";
import { stopEventPropagation } from "@/lib/event-propagation";
import {
  getAllTimezonePickerOptions,
  getTimezonePickerGroups,
  getTimezonePickerLabel,
} from "./constants";
import {
  PaletteEmptyState,
  PaletteNavRow,
  PaletteSearchField,
  PaletteSection,
  PaletteView,
} from "./palette-ui";

const TIME_FORMAT_OPTIONS = [
  { value: "12h", label: "12 Hour (1:00 PM)" },
  { value: "24h", label: "24 Hour (13:00)" },
] as const;

interface TimeRegionSettingsProps {
  localSettings: UserSettings;
  updateSetting: <K extends keyof UserSettings>(
    key: K,
    value: UserSettings[K],
  ) => void;
  goBack: () => void;
  goForward: (view: string) => void;
  currentView: string;
}

export function TimeRegionSettings({
  localSettings,
  updateSetting,
  goBack,
  goForward,
  currentView,
}: TimeRegionSettingsProps) {
  const [timezoneSearch, setTimezoneSearch] = useState("");
  const timezoneGroups = getTimezonePickerGroups();
  const allTimezones = getAllTimezonePickerOptions();
  const selectedTimezoneLabel = getTimezonePickerLabel(localSettings.timezone);
  const normalizedQuery = timezoneSearch.trim().toLowerCase();
  const filteredTimezones = normalizedQuery
    ? allTimezones
        .filter((timezone) => timezone.searchText.includes(normalizedQuery))
        .slice(0, 50)
    : [];

  const handleTimezoneSelect = (
    timezone: string,
    options?: { clearSearch?: boolean },
  ) => {
    updateSetting("timezone", timezone);

    if (options?.clearSearch) {
      setTimezoneSearch("");
    }

    goBack();
  };

  if (currentView === "time-region") {
    return (
      <PaletteView title="Time & Region" onBack={goBack}>
        <PaletteSection label="Region">
          <PaletteNavRow
            icon={Globe}
            label="Timezone"
            description={selectedTimezoneLabel}
            onClick={() => goForward("timezone")}
          />
        </PaletteSection>
        <PaletteSection label="Time Format">
          {TIME_FORMAT_OPTIONS.map((format) => (
            <PaletteNavRow
              key={format.value}
              icon={Clock}
              label={format.label}
              onClick={() => updateSetting("timeFormat", format.value)}
              checked={localSettings.timeFormat === format.value}
            />
          ))}
        </PaletteSection>
      </PaletteView>
    );
  }

  if (currentView === "timezone") {
    const renderTimezoneRow = (
      tz: (typeof allTimezones)[number],
      options?: { clearSearch?: boolean },
    ) => (
      <PaletteNavRow
        key={tz.value}
        icon={Globe}
        label={tz.label}
        description={tz.value}
        onClick={() => handleTimezoneSelect(tz.value, options)}
        checked={localSettings.timezone === tz.value}
      />
    );

    return (
      <PaletteView
        title="Time zone"
        backLabel="General"
        onBack={goBack}
        toolbar={
          <PaletteSearchField
            value={timezoneSearch}
            onChange={setTimezoneSearch}
            onKeyDown={stopEventPropagation}
            label="Search timezones"
            placeholder="Search timezones…"
          />
        }
      >
        {timezoneSearch ? (
          filteredTimezones.length === 0 ? (
            <PaletteEmptyState>No timezones found</PaletteEmptyState>
          ) : (
            filteredTimezones.map((tz) =>
              renderTimezoneRow(tz, { clearSearch: true }),
            )
          )
        ) : (
          Object.entries(timezoneGroups).map(([groupName, timezones]) => (
            <PaletteSection key={groupName} label={groupName}>
              {timezones.map((tz) => renderTimezoneRow(tz))}
            </PaletteSection>
          ))
        )}
      </PaletteView>
    );
  }

  return null;
}
