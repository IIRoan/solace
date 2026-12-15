import React, { useState } from "react";
import { Smartphone } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@workspace/ui/lib/toast";
import type { UserSettings } from "@/lib/types/calendar";
import {
  APP_NOTIFICATION_SETTING,
  APP_NOTIFICATION_WEB_HINT,
  EMAIL_REMINDER_SETTING,
  NOTIFICATION_SETTINGS_INTRO,
  PUSH_DEVICES_QUERY_KEY,
  PUSH_DEVICES_SECTION,
  TEST_NOTIFICATION_SETTING,
  TEST_NOTIFICATION_SUCCESS,
  formatPushDeviceLabel,
  formatPushDeviceLastSeen,
  getErrorMessage,
  getPushDevicesListStatus,
} from "@workspace/calendar-core";
import type { ApiResponse } from "@workspace/calendar-client";
import { calendarApiService } from "@/lib/calendar-api-service";
import { usePushDevices } from "@/hooks/use-push-devices";
import { SettingToggleRow } from "./setting-toggle-row";
import {
  PaletteButton,
  PaletteSection,
  PaletteSettingRow,
  PaletteView,
} from "./palette-ui";

const HINT_CLASS = "py-1 text-[13px] leading-[1.4] text-muted-foreground";

interface NotificationSettingsProps {
  localSettings: UserSettings;
  updateSetting: <K extends keyof UserSettings>(
    key: K,
    value: UserSettings[K],
  ) => void;
  goBack: () => void;
}

export function NotificationSettings({
  localSettings,
  updateSetting,
  goBack,
}: NotificationSettingsProps) {
  const [isSendingTest, setIsSendingTest] = useState(false);
  const queryClient = useQueryClient();
  const appEnabled = localSettings.pushNotifications !== false;

  const devicesQuery = usePushDevices(appEnabled);

  const handleSendTest = () => {
    if (isSendingTest) return;
    setIsSendingTest(true);
    void calendarApiService
      .sendTestPushNotification()
      .then(() => {
        toast.success(TEST_NOTIFICATION_SUCCESS);
        void queryClient.invalidateQueries({
          queryKey: PUSH_DEVICES_QUERY_KEY,
        });
      })
      .catch((error: unknown) => {
        toast.error(
          getErrorMessage(
            error,
            "Test notification not sent. Check your connection and try again.",
          ),
        );
      })
      .finally(() => {
        setIsSendingTest(false);
      });
  };

  return (
    <NotificationSettingsView
      localSettings={localSettings}
      updateSetting={updateSetting}
      goBack={goBack}
      isSendingTest={isSendingTest}
      onSendTest={handleSendTest}
      devices={devicesQuery.data?.devices ?? []}
      devicesLoading={devicesQuery.isLoading}
      devicesError={devicesQuery.isError}
    />
  );
}

type NotificationSettingsViewProps = {
  localSettings: UserSettings;
  updateSetting: <K extends keyof UserSettings>(
    key: K,
    value: UserSettings[K],
  ) => void;
  goBack: () => void;
  isSendingTest: boolean;
  onSendTest: () => void;
  devices: ApiResponse<"PushDevice">[];
  devicesLoading: boolean;
  devicesError: boolean;
};

export function NotificationSettingsView({
  localSettings,
  updateSetting,
  goBack,
  isSendingTest,
  onSendTest,
  devices,
  devicesLoading,
  devicesError,
}: NotificationSettingsViewProps) {
  const appEnabled = localSettings.pushNotifications !== false;
  const devicesStatus = getPushDevicesListStatus({
    appEnabled,
    loading: devicesLoading,
    error: devicesError,
    deviceCount: devices.length,
  });

  return (
    <PaletteView
      title="Notifications"
      subtitle={NOTIFICATION_SETTINGS_INTRO}
      onBack={goBack}
      showPrivacyFooter
    >
      <PaletteSection label="Mail">
        <SettingToggleRow
          checked={localSettings.emailNotifications}
          description={EMAIL_REMINDER_SETTING.description}
          label={EMAIL_REMINDER_SETTING.label}
          onToggle={() =>
            updateSetting(
              "emailNotifications",
              !localSettings.emailNotifications,
            )
          }
        />
      </PaletteSection>
      <PaletteSection label="App">
        <SettingToggleRow
          checked={appEnabled}
          description={APP_NOTIFICATION_SETTING.description}
          label={APP_NOTIFICATION_SETTING.label}
          onToggle={() => updateSetting("pushNotifications", !appEnabled)}
        />
        <p className={HINT_CLASS}>{APP_NOTIFICATION_WEB_HINT}</p>
        <PaletteSettingRow
          label={TEST_NOTIFICATION_SETTING.label}
          description={TEST_NOTIFICATION_SETTING.description}
        >
          <PaletteButton
            variant="secondary"
            loading={isSendingTest}
            disabled={!appEnabled || isSendingTest}
            onClick={onSendTest}
          >
            Send test
          </PaletteButton>
        </PaletteSettingRow>
      </PaletteSection>
      <PaletteSection label={PUSH_DEVICES_SECTION.label}>
        {devicesStatus === "paused" ? (
          <p className={HINT_CLASS}>{PUSH_DEVICES_SECTION.paused}</p>
        ) : null}
        {devicesStatus === "loading" ? (
          <p className={HINT_CLASS}>{PUSH_DEVICES_SECTION.loading}</p>
        ) : null}
        {devicesStatus === "error" ? (
          <p className={HINT_CLASS}>{PUSH_DEVICES_SECTION.error}</p>
        ) : null}
        {devicesStatus === "empty" ? (
          <p className={HINT_CLASS}>{PUSH_DEVICES_SECTION.empty}</p>
        ) : null}
        {devicesStatus === "ready"
          ? devices.map((device) => (
              <PaletteSettingRow
                key={device.id}
                icon={Smartphone}
                boxedIcon
                label={formatPushDeviceLabel({
                  platform: device.platform ?? "",
                  bundleId: device.bundleId ?? "",
                })}
                description={formatPushDeviceLastSeen(device.lastSeenAt)}
              />
            ))
          : null}
      </PaletteSection>
    </PaletteView>
  );
}
