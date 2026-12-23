import React from "react";
import { AppearanceSettingsContent } from "@workspace/native-core/components/settings/sections/AppearanceSettingsContent";
import {
  SheetGroup,
  SheetItem,
  SheetSection,
  SheetSwitchItem,
} from "@workspace/native-core/components/sheet/SheetSections";
import { useNativeUserSettings } from "@workspace/native-core/hooks/use-native-user-settings";
import { DISPLAY_OPTIONS, VIEW_OPTIONS } from "@/lib/calendar-view-options";

function DefaultViewSection() {
  const { settings, pendingKeys, updateSetting } = useNativeUserSettings();
  const defaultView = settings?.defaultView ?? "month";
  const viewPending = pendingKeys.has("defaultView");

  return (
    <SheetSection title="Default view">
      <SheetGroup>
        {VIEW_OPTIONS.map((option) => {
          const selected = defaultView === option.value;
          return (
            <SheetItem
              key={option.value}
              icon={option.icon}
              label={option.label}
              checked={selected}
              pending={selected && viewPending}
              onPress={() => updateSetting({ defaultView: option.value })}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
            />
          );
        })}
      </SheetGroup>
    </SheetSection>
  );
}

function DisplaySection() {
  const { settings, pendingKeys, updateSetting } = useNativeUserSettings();

  return (
    <SheetSection title="Calendar">
      <SheetGroup>
        {DISPLAY_OPTIONS.map(({ key, label, detail, icon }) => (
          <SheetSwitchItem
            key={key}
            icon={icon}
            label={label}
            detail={detail}
            value={settings?.[key] ?? false}
            onValueChange={(value) => updateSetting({ [key]: value })}
            pending={pendingKeys.has(key)}
            disabled={!settings}
          />
        ))}
      </SheetGroup>
    </SheetSection>
  );
}

export function CalendarAppearanceSettingsContent() {
  return (
    <AppearanceSettingsContent>
      <DisplaySection />
      <DefaultViewSection />
    </AppearanceSettingsContent>
  );
}
