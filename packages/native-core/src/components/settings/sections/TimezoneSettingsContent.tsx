import React, { useCallback, useMemo, useState } from "react";
import { timezoneGroupsFor, timezoneTitle, type TimezoneEntry } from "@workspace/calendar-core";
import { SettingsPage, useSettingsBack } from "@workspace/native-core/components/settings/SettingsPage";
import {
  SheetGroup,
  SheetItem,
  SheetMessage,
  SheetScroll,
  SheetSearchField,
  SheetSection,
} from "@workspace/native-core/components/sheet/SheetSections";
import { useNativeUserSettings } from "@workspace/native-core/hooks/use-native-user-settings";

export function TimezoneSettingsContent() {
  const goBack = useSettingsBack();

  const [search, setSearch] = useState("");

  const { settings, updateSetting } = useNativeUserSettings();

  const currentTimezone = settings?.timezone;
  const groups = useMemo(() => timezoneGroupsFor(currentTimezone), [currentTimezone]);

  const handleSelect = useCallback(
    (timezone: string) => {
      updateSetting({ timezone });
      goBack();
    },
    [updateSetting, goBack],
  );

  const filteredTimezones = useMemo(() => {
    if (!search.trim()) return null; // null = show grouped list
    const q = search.toLowerCase();
    return Object.values(groups).flat().filter(
      (tz) =>
        timezoneTitle(tz).toLowerCase().includes(q) ||
        tz.value.toLowerCase().includes(q),
    );
  }, [groups, search]);

  const renderRow = (tz: TimezoneEntry) => {
    const selected = currentTimezone === tz.value;
    const title = timezoneTitle(tz);
    return (
      <SheetItem
        key={tz.value}
        icon="globe"
        label={title}
        detail={tz.value}
        checked={selected}
        onPress={() => handleSelect(tz.value)}
        accessibilityRole="radio"
        accessibilityState={{ selected }}
        accessibilityLabel={`${title} (${tz.value})`}
      />
    );
  };

  return (
    <SettingsPage title="Timezone">
      <SheetScroll>
        <SheetSearchField
          value={search}
          onChangeText={setSearch}
          placeholder="Search timezones…"
          accessibilityLabel="Search timezones"
        />

        {filteredTimezones !== null ? (
          filteredTimezones.length === 0 ? (
            <SheetMessage text="No timezones found" />
          ) : (
            <SheetSection title="Results">
              <SheetGroup>{filteredTimezones.map(renderRow)}</SheetGroup>
            </SheetSection>
          )
        ) : (
          Object.entries(groups).map(([title, zones]) => (
            <SheetSection key={title} title={title}>
              <SheetGroup>{zones.map(renderRow)}</SheetGroup>
            </SheetSection>
          ))
        )}
      </SheetScroll>
    </SettingsPage>
  );
}
