"use client";

import { ThemePicker } from "./theme-picker";
import { SettingToggleRow } from "@/components/command-palette/setting-toggle-row";
import type { UserSettings } from "@workspace/calendar-core";
import { AccountProfileSection } from "@/components/command-palette/account-settings-profile-section";
import { getTimezonePickerLabel } from "@/components/command-palette/constants";
import {
  PaletteButton,
  PaletteNavRow,
  PaletteSection,
  PaletteSegmentedControl,
  PaletteSettingRow,
  PaletteView,
} from "@/components/command-palette/palette-ui";
import { confirmActionToast } from "./settings-confirm-toast";

const TIME_FORMAT_OPTIONS = [
  { value: "12h", label: "12-hour" },
  { value: "24h", label: "24-hour" },
] as const;

export function GeneralSettings({
  localSettings,
  updateSetting,
  goBack,
  onOpenTimezone,
  onOpenInvites,
  accountName,
  accountEmail,
  accountImage,
  sessionLoading = false,
  updatingProfile = false,
  handleUpdateProfile,
  saving = false,
  handleReset,
}: {
  localSettings: UserSettings | null;
  updateSetting?: <K extends keyof UserSettings>(
    key: K,
    value: UserSettings[K],
  ) => void;
  goBack: () => void;
  onOpenTimezone?: () => void;
  onOpenInvites?: () => void;
  accountName?: string | null;
  accountEmail?: string | null;
  accountImage?: string | null;
  sessionLoading?: boolean;
  updatingProfile?: boolean;
  handleUpdateProfile?: (values: { image: string | null }) => Promise<void>;
  saving?: boolean;
  handleReset?: () => void;
}) {
  const selectedTimezoneLabel = localSettings?.timezone
    ? getTimezonePickerLabel(localSettings.timezone)
    : null;

  return (
    <PaletteView
      title="General"
      subtitle="Appearance, time preferences, and your Solace profile."
      onBack={goBack}
      showPrivacyFooter
    >
      <PaletteSection label="Appearance">
        <ThemePicker />
        {localSettings && updateSetting ? (
          <>
            <SettingToggleRow
              label="Show week numbers"
              description="Show the week beside each row in Month view"
              checked={localSettings.showWeekNumbers}
              disabled={saving}
              onToggle={() => updateSetting("showWeekNumbers", !localSettings.showWeekNumbers)}
            />
            <SettingToggleRow
              label="Compact view"
              description="Fit more events in the calendar"
              checked={localSettings.compactView}
              disabled={saving}
              onToggle={() => updateSetting("compactView", !localSettings.compactView)}
            />
          </>
        ) : null}
      </PaletteSection>

      {localSettings && updateSetting ? (
        <PaletteSection label="Time and region">
          {onOpenTimezone ? (
            <PaletteNavRow
              label="Time zone"
              description="Used for events, reminders, and mail timestamps"
              value={selectedTimezoneLabel ?? localSettings.timezone}
              onClick={onOpenTimezone}
            />
          ) : null}
          <PaletteSettingRow
            label="Time format"
            description="Applies to Calendar and Mail"
          >
            <PaletteSegmentedControl
              label="Time format"
              value={localSettings.timeFormat === "12h" ? "12h" : "24h"}
              options={TIME_FORMAT_OPTIONS}
              onValueChange={(next) => updateSetting("timeFormat", next)}
            />
          </PaletteSettingRow>
        </PaletteSection>
      ) : null}

      <PaletteSection label="Profile">
        <AccountProfileSection
          displayName={accountName?.trim() || null}
          displayEmail={accountEmail?.trim() || null}
          accountImage={accountImage}
          sessionLoading={sessionLoading}
          updatingProfile={updatingProfile}
          handleUpdateProfile={handleUpdateProfile}
        />
      </PaletteSection>

      {onOpenInvites || handleReset ? (
        <PaletteSection label="Account">
          {onOpenInvites ? (
            <PaletteNavRow
              label="Invites"
              description="Invite friends to join Solace"
              onClick={onOpenInvites}
            />
          ) : null}
          {handleReset ? (
            <PaletteSettingRow
              label="Reset preferences"
              description="Restore preferences to their original values"
            >
              <PaletteButton
                variant="secondary"
                loading={saving}
                disabled={saving}
                onClick={() =>
                  confirmActionToast({
                    id: "confirm-reset-preferences",
                    title: "Reset preferences?",
                    description:
                      "This will reset all preferences to their default values. This cannot be undone.",
                    confirmLabel: "Reset preferences",
                    destructive: true,
                    onConfirm: handleReset,
                  })
                }
              >
                Reset
              </PaletteButton>
            </PaletteSettingRow>
          ) : null}
        </PaletteSection>
      ) : null}
    </PaletteView>
  );
}
